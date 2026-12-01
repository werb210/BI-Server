// BI_SERVER_EMAIL_CONTACTS_v1 (Todd 2026-12-01, HubSpot parity) - the BI copy of BF-Server's email contacts. BF-Server
// reads the staff mailboxes (Microsoft 365) and hands BI-Server what it finds, through the internal service routes:
//   - Mail a BI staff member sends to someone not in the BI CRM creates that contact (BF's "New contacts from logged
//     email" setting decides: off / work addresses only / everyone), and the email is logged on the contact's
//     timeline either way.
//   - When a BI contact emails staff, the job title, company and phones under their name fill the BLANK fields on
//     their contact. Nothing staff typed is overwritten; each fill shows in the contact's History as "Email".
import { actorFrom } from "../../lib/crmActor";
import { emailHtmlToText, parseSignature, topMessage } from "./emailSignature";

type Db = { query: (sql: string, params: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type CreateMode = "off" | "work" | "all";
export type Recipient = { address: string; name?: string | null };

const INTERNAL_RE = /@(boreal\.(financial|insure)|keystonecrm\.online)$/i;
const ROBOT_RE = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|bounce[s]?|alerts?|automated|system)[@+.-]/i;
// Personal mail providers (kept in step with BF-Server's FREE_EMAIL_DOMAINS for the common ones).
const FREE = new Set(["gmail.com", "googlemail.com", "yahoo.com", "yahoo.ca", "hotmail.com", "hotmail.ca", "outlook.com", "live.com",
  "live.ca", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "shaw.ca", "telus.net", "rogers.com", "sympatico.ca",
  "bell.net", "videotron.ca", "cogeco.ca", "eastlink.ca", "protonmail.com", "proton.me", "gmx.com", "mail.com", "ymail.com"]);

export const isFreeMail = (a: string) => FREE.has(String(a.split("@")[1] ?? "").toLowerCase());

export function nameFromAddress(address: string): string {
  const local = String(address.split("@")[0] ?? address);
  const guess = local.replace(/[._-]+/g, " ").replace(/[0-9]+/g, " ").trim().replace(/\s+/g, " ")
    .split(" ").map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(" ").trim();
  return guess || address;
}

export function toE164(v: string | null | undefined): string | null {
  const d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d.startsWith("1")) return "+" + d;
  return null;
}

function cleanAddresses(list: Recipient[]): Map<string, Recipient> {
  const out = new Map<string, Recipient>();
  for (const r of Array.isArray(list) ? list : []) {
    const address = String(r?.address ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || INTERNAL_RE.test(address) || ROBOT_RE.test(address)) continue;
    if (!out.has(address)) out.set(address, { address, name: r?.name ?? null });
  }
  return out;
}

/** A sent email: create contacts for new recipients (per mode) and log it on every matching contact's timeline. */
export async function logSentEmail(db: Db, input: {
  mode: CreateMode; recipients: Recipient[]; subject?: string | null; body?: string | null; at?: string | null;
  message_id?: string | null; staff_user_id?: string | null; staff_name?: string | null;
}): Promise<{ created: number; logged: number }> {
  const wanted = cleanAddresses(input.recipients);
  if (!wanted.size) return { created: 0, logged: 0 };
  const addresses = [...wanted.keys()];
  const known = await db.query(
    `SELECT lower(btrim(email)) AS e FROM bi_contacts WHERE lower(btrim(email)) = ANY($1::text[])
     UNION SELECT lower(btrim(secondary_email)) FROM bi_contacts WHERE lower(btrim(secondary_email)) = ANY($1::text[])`,
    [addresses],
  );
  const knownSet = new Set(known.rows.map((r) => String(r.e)));
  let created = 0;
  if (input.mode !== "off") {
    for (const r of wanted.values()) {
      if (knownSet.has(r.address) || (input.mode === "work" && isFreeMail(r.address))) continue;
      const raw = String(r.name ?? "").trim();
      const name = raw && !raw.includes("@") ? raw : nameFromAddress(r.address);
      const [first, ...rest] = name.split(/\s+/);
      const ins = await db.query(
        `INSERT INTO bi_contacts (full_name, first_name, last_name, email, tags, outreach_status, source_first, created_at, updated_at)
         SELECT $1, $2, $3, $4, ARRAY['email']::text[], 'contacted', 'email', now(), now()
          WHERE NOT EXISTS (SELECT 1 FROM bi_contacts WHERE lower(btrim(email)) = $4)`,
        [name, first ?? "", rest.join(" "), r.address],
      );
      created += ins.rowCount ?? 0;
    }
  }
  const contacts = await db.query(
    `SELECT id::text AS id FROM bi_contacts WHERE lower(btrim(email)) = ANY($1::text[]) OR lower(btrim(coalesce(secondary_email, ''))) = ANY($1::text[])`,
    [addresses],
  );
  const text = topMessage(emailHtmlToText(String(input.body ?? ""))).join("\n").slice(0, 8000);
  const at = input.at && !Number.isNaN(Date.parse(input.at)) ? input.at : new Date().toISOString();
  const meta = { subject: input.subject ?? null, direction: "outbound", source: "outlook", graph_message_id: input.message_id ?? null };
  let logged = 0;
  for (const c of contacts.rows) {
    const r = await db.query(
      `INSERT INTO bi_contact_activity (contact_id, actor_id, actor_name, event_type, body, meta, occurred_at, created_at)
       SELECT $1::uuid, $2, $3, 'email', $4, $5::jsonb, $6::timestamptz, now()
        WHERE $7::text IS NULL OR NOT EXISTS (
          SELECT 1 FROM bi_contact_activity WHERE contact_id = $1::uuid AND event_type = 'email' AND meta->>'graph_message_id' = $7)`,
      [c.id, input.staff_user_id ?? null, input.staff_name ?? null, text || null, JSON.stringify(meta), at, input.message_id ?? null],
    );
    logged += r.rowCount ?? 0;
  }
  return { created, logged };
}

/** Which blank BI contact fields a signature fills. Pure, so the rules are easy to test. */
export function biSignatureFills(contact: Record<string, any>, sig: ReturnType<typeof parseSignature>): Record<string, string> {
  const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === "";
  const out: Record<string, string> = {};
  if (sig.title && blank(contact.title)) out.title = sig.title.slice(0, 200);
  if (sig.company && blank(contact.organization_name) && blank(contact.company_id)) out.organization_name = sig.company.slice(0, 200);
  const office = toE164(sig.phone);
  const mobile = toE164(sig.mobile);
  if (blank(contact.phone_e164) && (office || mobile)) out.phone_e164 = (office ?? mobile)!;
  const phoneNow = out.phone_e164 ?? contact.phone_e164;
  if (mobile && blank(contact.secondary_phone) && mobile !== phoneNow) out.secondary_phone = mobile;
  if (sig.website && blank(contact.linkedin_url) && /linkedin\.com\//i.test(sig.website)) out.linkedin_url = sig.website.slice(0, 300);
  return out;
}

/** Fill blank fields on every BI contact with this email from the sender's signature. Returns how many changed. */
export async function enrichFromSignature(db: Db, sender: Recipient, body: string): Promise<number> {
  const address = String(sender?.address ?? "").trim().toLowerCase();
  if (!address.includes("@") || INTERNAL_RE.test(address) || ROBOT_RE.test(address)) return 0;
  const rows = await db.query(
    `SELECT id::text AS id, COALESCE(NULLIF(full_name, ''), trim(concat_ws(' ', first_name, last_name))) AS name,
            title, organization_name, company_id, phone_e164, secondary_phone, linkedin_url
       FROM bi_contacts WHERE lower(btrim(email)) = $1 OR lower(btrim(coalesce(secondary_email, ''))) = $1 LIMIT 5`,
    [address],
  );
  let changed = 0;
  for (const c of rows.rows) {
    const sig = parseSignature(String(body ?? ""), String(sender.name ?? "").trim() || String(c.name ?? ""));
    const fills = biSignatureFills(c, sig);
    const cols = Object.keys(fills);
    if (!cols.length) continue;
    // Each column is re-checked as blank in the UPDATE, so a value staff typed a second ago still wins.
    const sets = cols.map((col, i) => `${col} = CASE WHEN COALESCE(btrim(${col}::text), '') = '' THEN $${i + 2} ELSE ${col} END`);
    const params: unknown[] = [c.id, ...cols.map((col) => fills[col])];
    const n = params.length + 1;
    params.push(null, "email");
    const r = await db.query(`UPDATE bi_contacts SET ${sets.join(", ")}, updated_at = now() FROM ${actorFrom(n)} WHERE id = $1::uuid`, params);
    changed += r.rowCount ?? 0;
  }
  return changed;
}
