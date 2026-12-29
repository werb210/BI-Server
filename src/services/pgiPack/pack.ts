// BI_SERVER_PGI_PACK_v1 (Todd 2026-12-29) - the tracked PGI pack. A personal link per person (signed, so it can't be
// guessed or edited): boreal.insure/pack?t=... Opening it is a first engagement for the PGI register (with the date it
// happened), each file's viewing time is kept, and a view of 1 minute or more (Todd: "change that to 1 minute") sends the
// person's owner a follow-up task, once.
import crypto from "node:crypto";

export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type TaskFn = (assigneeUserId: string, title: string, notes: string) => Promise<{ ok: boolean; error?: string }>;

export const PACK_PAGE = "https://www.boreal.insure/pack";
export const ALERT_SECONDS = 60;
export const MAX_PING_SECONDS = 30;
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENDER = /^[0-9a-zA-Z_-]{1,64}$/;
const CHANNELS = new Set(["li", "em", "sms", "x"]);

const secret = () => process.env.JWT_SECRET || process.env.BI_JWT_SECRET || "dev-only-pack-secret";
const sign = (s: string) => crypto.createHmac("sha256", secret()).update(`pack:${s}`).digest("base64url").slice(0, 22);

/** contact.sender.channel.signature - the sender (a staff id) and channel say who sent it and where. */
export function packToken(contactId: string, senderId?: string | null, channel = "x"): string {
  const sender = senderId && SENDER.test(senderId) ? senderId : "-";
  const ch = CHANNELS.has(channel) ? channel : "x";
  const body = `${contactId}.${sender}.${ch}`;
  return `${body}.${sign(body)}`;
}
export function readPackToken(t: unknown): { contactId: string; senderId: string | null; channel: string } | null {
  const parts = String(t ?? "").split(".");
  if (parts.length !== 4) return null;
  const [id, sender, ch, sig] = parts;
  if (!UUID.test(id) || !(sender === "-" || SENDER.test(sender)) || !CHANNELS.has(ch)) return null;
  const want = sign(`${id}.${sender}.${ch}`);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  return { contactId: id, senderId: sender === "-" ? null : sender, channel: ch };
}
export function packUrl(contactId: string, senderId?: string | null, channel = "x"): string {
  return `${PACK_PAGE}?t=${packToken(contactId, senderId, channel)}`;
}

export async function listItems(db: Db, activeOnly = true) {
  const r = await db.query(
    `SELECT id::text, title, kind, content_type, size_bytes, sort, active, created_at FROM bi_pack_items
      ${activeOnly ? "WHERE active" : ""} ORDER BY sort, created_at`);
  return r.rows;
}

/** One heartbeat from the pack page: up to 30 seconds more on one file (or on the page itself). */
export async function recordPing(
  db: Db,
  input: { token: unknown; session: unknown; itemId?: unknown; seconds?: unknown; ip?: string | null; userAgent?: string | null },
  deps: { task?: TaskFn | null; now?: Date } = {},
): Promise<{ ok: boolean; error?: string; alerted?: boolean }> {
  const who = readPackToken(input.token);
  if (!who) return { ok: false, error: "bad_link" };
  const session = typeof input.session === "string" && /^[0-9a-zA-Z_-]{8,64}$/.test(input.session) ? input.session : null;
  if (!session) return { ok: false, error: "bad_session" };
  const itemId = typeof input.itemId === "string" && UUID.test(input.itemId) ? input.itemId : null;
  const secs = Math.max(0, Math.min(MAX_PING_SECONDS, Math.floor(Number(input.seconds) || 0)));
  const contact = (await db.query(`SELECT id::text, full_name, organization_name, owner_user_id, outreach_owner_id FROM bi_contacts WHERE id = $1::uuid`, [who.contactId])).rows[0];
  if (!contact) return { ok: false, error: "bad_link" };
  const first = (await db.query(`SELECT 1 FROM bi_pack_views WHERE session_id = $1 LIMIT 1`, [session])).rows.length === 0;
  await db.query(
    `INSERT INTO bi_pack_views (contact_id, sender_id, channel, session_id, item_id, seconds, ip, user_agent)
     VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, $7, $8)
     ON CONFLICT (session_id, coalesce(item_id, '00000000-0000-0000-0000-000000000000'::uuid))
     DO UPDATE SET seconds = bi_pack_views.seconds + EXCLUDED.seconds, last_at = now()`,
    [who.contactId, who.senderId, who.channel, session, itemId, secs, input.ip?.slice(0, 80) ?? null, input.userAgent?.slice(0, 300) ?? null]);
  if (first) {
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1::uuid, NULL, 'PGI pack', 'pgi_pack', 'opened', $2, $3::jsonb)`,
      [who.contactId, `Opened the PGI pack${who.channel === "li" ? " (LinkedIn link)" : who.channel === "em" ? " (email link)" : ""}`, JSON.stringify({ session, channel: who.channel })]);
  }
  // A minute or more in all: alert once, with what they looked at.
  const total = Number((await db.query(`SELECT coalesce(sum(seconds), 0)::int AS s FROM bi_pack_views WHERE contact_id = $1::uuid`, [who.contactId])).rows[0]?.s ?? 0);
  if (total < ALERT_SECONDS) return { ok: true };
  const claim = await db.query(`INSERT INTO bi_pack_alerts (contact_id) VALUES ($1::uuid) ON CONFLICT DO NOTHING RETURNING contact_id`, [who.contactId]);
  if (!claim.rows.length) return { ok: true };
  const enr = (await db.query(`SELECT assigned_to FROM bi_li_enrollments WHERE contact_id = $1::uuid AND assigned_to IS NOT NULL ORDER BY updated_at DESC LIMIT 1`, [who.contactId])).rows[0];
  const assignee = who.senderId ?? contact.outreach_owner_id ?? contact.owner_user_id ?? enr?.assigned_to ?? process.env.PGI_PACK_ALERT_USER_ID ?? null;
  await db.query(`UPDATE bi_pack_alerts SET assignee = $2 WHERE contact_id = $1::uuid`, [who.contactId, assignee]);
  const seen = (await db.query(
    `SELECT coalesce(i.title, 'the pack page') AS title, sum(v.seconds)::int AS s FROM bi_pack_views v LEFT JOIN bi_pack_items i ON i.id = v.item_id
      WHERE v.contact_id = $1::uuid GROUP BY 1 ORDER BY 2 DESC`, [who.contactId])).rows;
  const lines = seen.map((x: any) => `- ${x.title}: ${Math.round(Number(x.s) / 60 * 10) / 10} min`).join("\n");
  const name = `${contact.full_name ?? "Someone"}${contact.organization_name ? ` (${contact.organization_name})` : ""}`;
  await db.query(
    `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
     VALUES (gen_random_uuid(), $1::uuid, NULL, 'PGI pack', 'pgi_pack', 'engaged', $2, $3::jsonb)`,
    [who.contactId, `Spent over a minute in the PGI pack:\n${lines}`, JSON.stringify({ total_seconds: total })]);
  if (assignee && deps.task) {
    await deps.task(String(assignee), `Call now: ${name} is reading the PGI pack`, `${name} has spent over a minute in the PGI pack.\n${lines}\n\nThey're interested right now - call or message them.`)
      .catch((err: unknown) => console.warn("[pgi_pack] task failed", err instanceof Error ? err.message : String(err)));
  }
  return { ok: true, alerted: true };
}

/** For the contact card: every pack visit, newest first. */
export async function contactViews(db: Db, contactId: string) {
  const r = await db.query(
    `SELECT v.session_id, v.channel, min(v.started_at) AS started_at, max(v.last_at) AS last_at, sum(v.seconds)::int AS seconds,
            json_agg(json_build_object('title', coalesce(i.title, 'the pack page'), 'seconds', v.seconds) ORDER BY v.seconds DESC) AS items
       FROM bi_pack_views v LEFT JOIN bi_pack_items i ON i.id = v.item_id
      WHERE v.contact_id = $1::uuid GROUP BY v.session_id, v.channel ORDER BY min(v.started_at) DESC LIMIT 50`, [contactId]);
  return r.rows;
}

/** A byte range of a file, for video seeking (iPhone Safari needs it). */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
  if (!m) return null;
  let start = m[1] === "" ? NaN : Number(m[1]);
  let end = m[2] === "" ? size - 1 : Number(m[2]);
  if (Number.isNaN(start)) { const n = Number(m[2]); if (!n) return null; start = Math.max(0, size - n); end = size - 1; }
  if (start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}
