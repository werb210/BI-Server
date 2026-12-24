// BI_SERVER_LI_CRM_SYNC_v1 (Todd 2026-12-20: "yes" to the LinkedIn <-> CRM sync) - every linked LinkedIn account's
// connections are kept in the Risk Management CRM, so a connection made by hand, years ago or today, is one contact
// with one timeline (website visits, emails, LinkedIn messages):
//   1. once a day, read each linked account's connections (100 a page, paced under Unipile's 10-a-minute limit,
//      resuming where it stopped), match each to a CRM contact by LinkedIn id, profile link, or a unique same-name
//      contact with no LinkedIn yet, and add the ones not in the CRM (tagged linkedin_connection, no email flow);
//   2. record who is connected to whom (bi_li_connections), so "my connections" sequences and the register know;
//   3. each day, find the LinkedIn profile of up to 25 lender and bank contacts that have none (Sales Navigator search by
//      name and firm, strict match), so their LinkedIn activity joins their record;
//   4. new connections, messages and reads keep arriving through the Unipile webhook as before.
import { logger } from "../../platform/logger";
import { listRelations, searchPeople, type LiUser } from "./unipile";
import { takeReads } from "./readBudget";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
const PAGE_PAUSE_MS = 6500;
const MAX_PAGES_PER_RUN = 40;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function nameOf(r: any): string {
  const n = String(r?.display_name ?? r?.name ?? [r?.first_name, r?.last_name].filter(Boolean).join(" ") ?? "").trim();
  return n.replace(/\s+/g, " ");
}
function pubOf(r: any): string | null {
  const p = String(r?.public_identifier ?? r?.public_id ?? "").trim();
  if (p) return p;
  const m = String(r?.profile_url ?? r?.public_profile_url ?? "").match(/linkedin\.com\/in\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** Match (or add) one connection; returns the contact id. */
export async function upsertConnection(db: Db, userId: string, r: any): Promise<string | null> {
  const uid = String(r?.id ?? r?.member_id ?? r?.provider_id ?? r?.user_id ?? "").trim();
  const name = nameOf(r);
  if (!uid && !name) return null;
  const pub = pubOf(r);
  const link = pub ? `https://www.linkedin.com/in/${pub}` : null;
  let cid: string | null = (await db.query(
    `SELECT id::text FROM bi_contacts
      WHERE ($1::text <> '' AND linkedin_provider_id = $1::text)
         OR ($2::text IS NOT NULL AND lower(rtrim(coalesce(linkedin_url, ''), '/')) LIKE '%/in/' || lower($2))
      ORDER BY (linkedin_provider_id = $1::text) DESC NULLS LAST LIMIT 1`, [uid, pub])).rows[0]?.id ?? null;
  if (!cid && name) {
    const same = (await db.query(
      `SELECT id::text FROM bi_contacts WHERE lower(btrim(full_name)) = lower($1) AND linkedin_provider_id IS NULL AND coalesce(linkedin_url, '') = '' LIMIT 2`, [name])).rows;
    if (same.length === 1) cid = same[0].id;
  }
  if (cid) {
    // BI_SERVER_LI_ACCEPTANCES_v1 - someone we invited from a sequence who is now a connection: that is an acceptance.
    // Unipile's relation.new webhook misses most of them, so the Accepted column read 2 when far more had accepted.
    const invited = (await db.query(
      `SELECT e.id::text FROM bi_li_enrollments e JOIN bi_contacts c ON c.id = e.contact_id
        WHERE e.contact_id = $1::uuid AND e.status = 'active' AND coalesce(c.linkedin_status, '') <> 'connected'
          AND EXISTS (SELECT 1 FROM bi_li_actions a WHERE a.enrollment_id = e.id AND a.kind = 'invite' AND a.outcome = 'sent')
          AND NOT EXISTS (SELECT 1 FROM bi_li_actions a WHERE a.enrollment_id = e.id AND a.kind = 'accept')
        ORDER BY e.created_at DESC LIMIT 1`, [cid])).rows[0];
    if (invited) {
      const { markAccepted } = await import("./sequences");
      await markAccepted(db as any, invited.id, { id: userId, name: null });
    }
    await db.query(
      `UPDATE bi_contacts SET linkedin_provider_id = coalesce(linkedin_provider_id, nullif($2, '')), linkedin_url = coalesce(linkedin_url, $3),
              linkedin_status = CASE WHEN linkedin_status IS NULL OR linkedin_status IN ('not_connected', 'invited') THEN 'connected' ELSE linkedin_status END,
              updated_at = now() WHERE id = $1::uuid`, [cid, uid, link]);
  } else {
    if (!name) return null;
    const parts = name.split(" ");
    cid = (await db.query(
      `INSERT INTO bi_contacts (full_name, first_name, last_name, title, linkedin_url, linkedin_provider_id, linkedin_status, linkedin_status_at, tags, source_first, outreach_status, outreach_updated_at)
       VALUES ($1, $2, $3, $4, $5, nullif($6, ''), 'connected', now(), ARRAY['linkedin_connection']::text[], 'linkedin_connection', 'cold', now()) RETURNING id::text`,
      [name, parts[0] ?? null, parts.slice(1).join(" ") || null, String(r?.headline ?? "").slice(0, 200) || null, link, uid])).rows[0]?.id ?? null;
    if (!cid) return null;
  }
  const on = r?.created_at ?? r?.connected_at ?? null;
  await db.query(
    `INSERT INTO bi_li_connections (user_id, contact_id, connected_on) VALUES ($1, $2::uuid, $3::date)
     ON CONFLICT (user_id, contact_id) DO UPDATE SET connected_on = coalesce(bi_li_connections.connected_on, EXCLUDED.connected_on)`,
    [userId, cid, on ? new Date(on).toISOString().slice(0, 10) : null]);
  return cid;
}

/** Read (part of) one account's connections; resumes from the saved cursor. */
export async function syncAccountConnections(db: Db, a: { user_id: string; account_id: string; cursor: string | null }, opts: { pause?: number } = {}) {
  let cursor = a.cursor;
  let seen = 0, pages = 0;
  for (; pages < MAX_PAGES_PER_RUN; pages++) {
    // BI_SERVER_LI_READ_BUDGET_v1 - a few pages a day, none in an account's first two weeks.
    if ((await takeReads(db, a.account_id, "relations", 1)) < 1) break;
    if (pages > 0) await sleep(opts.pause ?? PAGE_PAUSE_MS);
    const page = await listRelations(a.account_id, cursor, 100);
    for (const r of page.items) { if (await upsertConnection(db, a.user_id, r).catch(() => null)) seen++; }
    cursor = page.cursor;
    await db.query(`UPDATE bi_li_unipile_accounts SET relations_cursor = $2, relations_seen = coalesce(relations_seen, 0) + $3 WHERE user_id = $1`, [a.user_id, cursor, page.items.length]);
    if (!cursor || !page.items.length) break;
  }
  if (!cursor) await db.query(`UPDATE bi_li_unipile_accounts SET relations_synced_at = now(), relations_cursor = NULL WHERE user_id = $1`, [a.user_id]);
  return { seen, pages, done: !cursor };
}

const LENDER_SQL = `(c.outreach_segment = 'lender' OR c.tags && ARRAY['lender','bank','credit_union']::text[] OR co.kind IN ('lender', 'bank'))`;
/** Up to `limit` lender/bank contacts with no LinkedIn profile: look each one up by name and firm (strict match). */
export async function findMissingProfiles(db: Db, accountId: string, limit = 25, opts: { pause?: number } = {}): Promise<number> {
  const { rows } = await db.query(
    `SELECT c.id::text, c.full_name, c.first_name, c.last_name, coalesce(nullif(co.operating_name, ''), co.legal_name, c.organization_name) AS company
       FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE c.linkedin_provider_id IS NULL AND coalesce(c.linkedin_url, '') = '' AND coalesce(c.full_name, '') <> ''
        AND coalesce(c.linkedin_lookup_at, 'epoch'::timestamptz) < now() - interval '90 days' AND ${LENDER_SQL}
      ORDER BY c.updated_at DESC NULLS LAST LIMIT $1`, [limit]);
  let found = 0;
  for (const c of rows) {
    if (!c.company) { await db.query(`UPDATE bi_contacts SET linkedin_lookup_at = now() WHERE id = $1::uuid`, [c.id]); continue; }
    if ((await takeReads(db, accountId, "profile", 1)) < 1) break; // BI_SERVER_LI_READ_BUDGET_v1
    await db.query(`UPDATE bi_contacts SET linkedin_lookup_at = now() WHERE id = $1::uuid`, [c.id]);
    const hits: LiUser[] = await searchPeople(accountId, `${c.full_name} ${c.company}`, 5).catch(() => []);
    const want = String(c.full_name).toLowerCase().split(/\s+/);
    const firm = String(c.company).toLowerCase().split(/\W+/).filter((w: string) => w.length > 3);
    const hit = hits.find((u) => {
      const n = String(u.display_name ?? "").toLowerCase();
      const job = (u.work_experience ?? []).map((w) => String(w.company?.name ?? "")).join(" ").toLowerCase() + " " + String(u.headline ?? "").toLowerCase();
      return u.id && want.every((w) => n.includes(w)) && (firm.length === 0 || firm.some((w: string) => job.includes(w)));
    });
    if (hit) {
      const link = hit.profile_url || (hit.public_identifier ? `https://www.linkedin.com/in/${hit.public_identifier}` : null);
      await db.query(`UPDATE bi_contacts SET linkedin_provider_id = $2, linkedin_url = coalesce(linkedin_url, $3), updated_at = now() WHERE id = $1::uuid`, [c.id, hit.id, link]);
      found++;
    }
    await sleep(opts.pause ?? PAGE_PAUSE_MS);
  }
  return found;
}

/** BI_SERVER_LI_ACCEPTANCES_v1 - every 2 hours on weekdays, the newest page of each linked account's connections (LinkedIn
 *  lists newest first), so acceptances show the same day instead of waiting for the full daily sync. One read a check. */
const RECENT_EVERY_MS = 2 * 3_600_000;
const lastRecent = new Map<string, number>();
export async function recentAcceptancesTick(db: Db, now = new Date()): Promise<number> {
  const t = new Date(now.getTime() - 6 * 3_600_000);
  if (t.getUTCDay() === 0 || t.getUTCDay() === 6 || t.getUTCHours() < 8 || t.getUTCHours() >= 19) return 0;
  const accounts = (await db.query(`SELECT user_id, account_id FROM bi_li_unipile_accounts WHERE enabled AND disconnected_at IS NULL`)).rows;
  let seen = 0;
  for (const a of accounts) {
    if (now.getTime() - (lastRecent.get(a.account_id) ?? 0) < RECENT_EVERY_MS) continue;
    lastRecent.set(a.account_id, now.getTime());
    if ((await takeReads(db, a.account_id, "relations", 1)) < 1) continue;
    const page = await listRelations(a.account_id, null, 100);
    for (const r of page.items) { if (await upsertConnection(db, a.user_id, r)) seen++; }
  }
  return seen;
}

let running = false;
/** Once a day per linked account (the autopilot calls this every tick; it returns at once when there is nothing due). */
export async function crmSyncTick(db: Db): Promise<void> {
  if (running) return;
  running = true;
  try {
    const due = (await db.query(
      `SELECT user_id, account_id, relations_cursor AS cursor FROM bi_li_unipile_accounts
        WHERE enabled AND disconnected_at IS NULL AND (relations_cursor IS NOT NULL OR relations_synced_at IS NULL OR relations_synced_at < now() - interval '1 day')
        ORDER BY relations_synced_at NULLS FIRST LIMIT 1`)).rows[0];
    await recentAcceptancesTick(db).catch((err) => logger.warn({ err: (err as Error)?.message }, "linkedin.recent_acceptances_failed"));
    if (due) {
      const r = await syncAccountConnections(db, due);
      logger.info({ user: due.user_id, ...r }, "linkedin.crm_sync.connections");
      if (r.done) {
        const n = await findMissingProfiles(db, due.account_id, 10).catch((err) => { logger.warn({ err: (err as Error)?.message }, "linkedin.crm_sync.lookup_failed"); return 0; });
        logger.info({ user: due.user_id, found: n }, "linkedin.crm_sync.profiles");
      }
    }
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, "linkedin.crm_sync.failed");
  } finally { running = false; }
}
