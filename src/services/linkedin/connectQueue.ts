import { packUrl } from "../pgiPack/pack"; // BI_SERVER_PGI_PACK_v1
// BI_SERVER_LINKEDIN_CONNECT_v1 (Todd 2026-12-09) - the daily list of PGI contacts (lenders and banks first) to invite to
// connect on LinkedIn, by hand: the portal opens each person (their profile, or a LinkedIn search) and copies a note;
// staff click Connect and mark it. "no_email" shows only contacts with no email, the ones email cannot reach.
// LinkedIn allows about 100 invites a week. Same rules as BF-Server's list (BF_SERVER_LINKEDIN_CONNECT_QUEUE_v1).
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export const WEEKLY_INVITE_LIMIT = 100;
export const DEFAULT_DAILY = 15;
export const NOTE_MAX = 200; // LINKEDIN_COPY_NOTE_v1 - a free LinkedIn account allows 200 characters (Premium 300).
export const STATUSES = ["invited", "connected", "skipped"] as const;
export const DEFAULT_WORDING = {
  note: "Hi {first_name}, I'm with Boreal Risk Management. We work with lenders and brokers on personal guarantee insurance for their business borrowers. I'd be glad to connect.",
  message: "Thanks for connecting, {first_name}. Personal guarantee insurance helps hesitant business owners say yes, so lenders and brokers close more deals. Happy to show how it works if that's useful.\n\n{my_name}",
};

export function normalizeLinkedInUrl(raw: unknown): string | null {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/in\/([^/?#]+)/i);
  return m ? `https://www.linkedin.com/in/${decodeURIComponent(m[1]!).replace(/[^\p{L}\p{N}_-]/gu, "")}/` : null;
}

export function searchableCompany(company: unknown, email: unknown): string | null {
  const co = String(company ?? "").trim();
  if (!co) return null;
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const domain = String(email ?? "").split("@")[1]?.split(".")[0] ?? "";
  if (domain && squash(co) === squash(domain) && !/\s/.test(co)) return null;
  if (/^[a-z0-9-]+\.[a-z.]{2,}$/i.test(co)) return null;
  return co;
}


/** LINKEDIN_SEARCH_SHORT_COMPANY_v1 - LinkedIn matches every search word, so a full legal name
 *  ("Kentucky Farmers Bank Corporation") finds nobody when the profile says "Kentucky Farmers Bank".
 *  The search uses the first two words of the company with legal endings dropped. */
export function searchCompanyWords(company: string | null): string | null {
  if (!company) return null;
  const words = company.replace(/[(),.]/g, " ").split(/\s+/).filter(Boolean);
  const drop = /^(inc|incorporated|corp|corporation|co|company|llc|llp|lp|ltd|limited|plc|na|n\.a|bancorp|bancshares|holdings?|group|the|of|and|&)$/i;
  while (words.length && drop.test(words[words.length - 1]!)) words.pop();
  while (words.length && /^the$/i.test(words[0]!)) words.shift();
  const out = words.slice(0, 2).join(" ");
  return out || null;
}

export function openUrlFor(c: { linkedin_url?: string | null; name?: string | null; company?: string | null; email?: string | null }): string {
  const saved = normalizeLinkedInUrl(c.linkedin_url);
  if (saved) return saved;
  const q = [String(c.name ?? "").trim(), searchCompanyWords(searchableCompany(c.company, c.email))].filter(Boolean).join(" ");
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
}

export const PGI_BOOKING_URL = "https://boreal.financial/book-pgi";
export function myBookingUrl(myName?: string | null): string {
  const first = String(myName ?? "").trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z0-9]/g, "") ?? "";
  return first ? `https://boreal.financial/book-${first}` : PGI_BOOKING_URL;
}
export function fillWording(text: string, v: { first_name?: string | null; name?: string | null; company?: string | null; my_name?: string | null; contact_id?: string | null; my_id?: string | null }): string {
  const first = String(v.first_name ?? "").trim() || String(v.name ?? "").trim().split(/\s+/)[0] || "there";
  return text.replace(/\{first_name\}/g, first).replace(/\{company\}/g, String(v.company ?? "").trim() || "your organization")
    .replace(/\{my_name\}/g, String(v.my_name ?? "").trim())
    // BI_SERVER_LI_BOOKING_LINK_v1 (Todd 2026-12-20) - {booking_link}: the PGI team page (whoever is free takes it);
    // {my_booking_link}: the sender's own page, boreal.financial/book-<first name>.
    .replace(/\{booking_link\}/g, PGI_BOOKING_URL)
    .replace(/\{my_booking_link\}/g, myBookingUrl(v.my_name))
    // BI_SERVER_PGI_PACK_v1 - {pack_link}: this person's tracked PGI pack, made out from the sender (LinkedIn channel).
    .replace(/\{pack_link\}/g, v.contact_id ? packUrl(v.contact_id, v.my_id ?? null, "li") : "https://www.boreal.insure").trim();
}

export async function connectWording(db: Db): Promise<{ note: string; message: string }> {
  const r = (await db.query(`SELECT note, message FROM bi_linkedin_connect_settings WHERE id = 1`)).rows[0];
  return { note: r?.note || DEFAULT_WORDING.note, message: r?.message || DEFAULT_WORDING.message };
}

export async function saveConnectWording(db: Db, w: { note?: unknown; message?: unknown }, who: string | null) {
  const note = typeof w.note === "string" ? w.note.trim() : null;
  const message = typeof w.message === "string" ? w.message.trim() : null;
  if (note && note.length > NOTE_MAX) throw Object.assign(new Error(`LinkedIn allows ${NOTE_MAX} characters in a connection note (this one has ${note.length}).`), { status: 400 });
  if (message && message.length > 3000) throw Object.assign(new Error("The message is too long."), { status: 400 });
  await db.query(
    `INSERT INTO bi_linkedin_connect_settings (id, note, message, updated_by, updated_at) VALUES (1, $1, $2, $3, now())
     ON CONFLICT (id) DO UPDATE SET note = EXCLUDED.note, message = EXCLUDED.message, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [note || null, message || null, who],
  );
  return connectWording(db);
}

export const NAME_SQL = `coalesce(nullif(btrim(c.full_name), ''), nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''))`;
export const COMPANY_SQL = `coalesce(nullif(btrim(co.operating_name), ''), nullif(btrim(co.legal_name), ''), nullif(btrim(c.organization_name), ''))`;
const REASONS = ["Lender or bank", "Broker", "Contact"];

export async function dailyQueue(db: Db, opts: { userKey: string | null; noEmail?: boolean; limit?: number; myName?: string | null }) {
  const daily = Math.max(1, Math.min(25, Math.floor(Number(opts.limit) || DEFAULT_DAILY)));
  const week = Number((await db.query(
    `SELECT count(*)::int AS n FROM bi_contacts WHERE linkedin_status = 'invited' AND linkedin_status_at > now() - interval '7 days' AND ($1::text IS NULL OR linkedin_status_by = $1)`,
    [opts.userKey])).rows[0]?.n ?? 0);
  const today = Number((await db.query(
    `SELECT count(*)::int AS n FROM bi_contacts WHERE linkedin_status = 'invited' AND linkedin_status_at >= date_trunc('day', now()) AND ($1::text IS NULL OR linkedin_status_by = $1)`,
    [opts.userKey])).rows[0]?.n ?? 0);
  const take = Math.max(0, Math.min(daily - today, WEEKLY_INVITE_LIMIT - week));
  // BI_SERVER_LI_SEQUENCE_BUILDER_v1 - people only: a "contact" named after its firm is left out.
  const where = `c.linkedin_status IS NULL AND coalesce(c.outreach_excluded, false) = false AND ${NAME_SQL} IS NOT NULL
                 AND lower(btrim(${NAME_SQL})) NOT IN (lower(btrim(coalesce(co.operating_name, ''))), lower(btrim(coalesce(co.legal_name, ''))), lower(btrim(coalesce(c.organization_name, ''))))
                 AND ($1::boolean = false OR coalesce(btrim(c.email), '') = '')`;
  const remaining = Number((await db.query(`SELECT count(*)::int AS n FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id WHERE ${where}`, [opts.noEmail === true])).rows[0]?.n ?? 0);
  const base = { invitedToday: today, invitedThisWeek: week, weeklyLimit: WEEKLY_INVITE_LIMIT, daily, remaining, noEmail: opts.noEmail === true };
  if (take === 0) return { ...base, items: [] };
  const { rows } = await db.query(
    `SELECT c.id, ${NAME_SQL} AS name, c.first_name, c.title, c.email, c.linkedin_url, ${COMPANY_SQL} AS company,
            CASE WHEN c.outreach_segment = 'lender' OR c.promoted_lender_id IS NOT NULL OR c.tags && ARRAY['lender','bank','credit_union']::text[]
                   OR co.kind IN ('lender', 'bank') OR co.tags && ARRAY['lender','bank','credit_union']::text[] THEN 0
                 WHEN c.outreach_segment = 'broker' OR c.tags && ARRAY['broker']::text[] OR co.kind = 'broker' THEN 1 ELSE 2 END AS rank
       FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE ${where}
      ORDER BY rank, (c.linkedin_url IS NULL), c.updated_at DESC NULLS LAST
      LIMIT $2`,
    [opts.noEmail === true, take],
  );
  const w = await connectWording(db);
  const items = rows.map((r) => ({
    id: String(r.id), name: r.name, company_name: r.company ?? null, job_title: r.title ?? null,
    linkedin_url: normalizeLinkedInUrl(r.linkedin_url), open_url: openUrlFor({ linkedin_url: r.linkedin_url, name: r.name, company: r.company, email: r.email }),
    reason: REASONS[Number(r.rank)] ?? "Contact",
    note: fillWording(w.note, { first_name: r.first_name, name: r.name, company: searchableCompany(r.company, r.email), my_name: opts.myName }).slice(0, NOTE_MAX),
  }));
  return { ...base, items };
}

/** Records where a contact stands; "connected" returns the first message, filled in, for staff to paste. */
export async function setLinkedInStatus(db: Db, id: string, status: (typeof STATUSES)[number] | null, who: string | null, linkedinUrl: string | null, myName: string | null) {
  const { rows } = await db.query(
    `UPDATE bi_contacts SET linkedin_status = $2, linkedin_status_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,
            linkedin_status_by = CASE WHEN $2::text IS NULL THEN NULL ELSE $3 END, linkedin_url = coalesce($4, linkedin_url), updated_at = now()
      WHERE id = $1::uuid
      RETURNING id::text AS id, linkedin_status, linkedin_url, first_name, full_name, organization_name, email`,
    [id, status, who, linkedinUrl],
  );
  const r = rows[0];
  if (!r) return null;
  let message: string | null = null;
  if (status === "connected") {
    const w = await connectWording(db);
    message = fillWording(w.message, { first_name: r.first_name, name: r.full_name, company: searchableCompany(r.organization_name, r.email), my_name: myName });
  }
  return { id: r.id, linkedin_status: r.linkedin_status, linkedin_url: r.linkedin_url, message, open_url: openUrlFor({ linkedin_url: r.linkedin_url, name: r.full_name, company: r.organization_name, email: r.email }) };
}

/** Lender and bank organizations, for BF-Server's LinkedIn company audience. */
export async function lenderCompanies(db: Db): Promise<Array<{ name: string; domain: string | null }>> {
  const { rows } = await db.query(
    `SELECT name, max(domain) AS domain FROM (
       SELECT coalesce(nullif(btrim(co.operating_name), ''), btrim(co.legal_name)) AS name,
              nullif(lower(regexp_replace(regexp_replace(coalesce(co.website, ''), '^https?://(www\\.)?', ''), '/.*$', '')), '') AS domain
         FROM bi_companies co
        WHERE co.kind IN ('lender', 'bank') OR co.tags && ARRAY['lender','bank','credit_union']::text[]
           OR EXISTS (SELECT 1 FROM bi_contacts c WHERE c.company_id = co.id AND (c.outreach_segment = 'lender' OR c.tags && ARRAY['lender','bank','credit_union']::text[]))
       UNION ALL
       SELECT btrim(c.organization_name), nullif(lower(split_part(c.email, '@', 2)), '')
         FROM bi_contacts c
        WHERE coalesce(btrim(c.organization_name), '') <> '' AND c.company_id IS NULL
          AND (c.outreach_segment = 'lender' OR c.tags && ARRAY['lender','bank','credit_union']::text[])
     ) x WHERE coalesce(name, '') <> '' GROUP BY name ORDER BY name LIMIT 5000`,
  );
  const free = /^(gmail|yahoo|hotmail|outlook|live|icloud|aol|msn|me|shaw|telus|rogers|sympatico|bell)\./i;
  return rows.map((r) => ({ name: String(r.name).slice(0, 200), domain: r.domain && !free.test(String(r.domain)) ? String(r.domain).slice(0, 200) : null }));
}
