// BI_SERVER_AUTOMATION_EVENTS_v1 - sends the PGI events in bi_automation_outbox (written by database triggers, see
// migrations/2027_02_19_automation_outbox.sql) to BF-Server, whose workflow engine runs the BI silo's automations.
// Each event carries the facts a workflow needs (names, email, phone, business, amounts, owner), so BF-Server never
// reads BI tables. Once a day it also queues "policy renews in 60 days" for active policies.
import { pool } from "../db";
import { logger } from "../platform/logger";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
type Post = (events: unknown[]) => Promise<{ ok: boolean; status: number; body: any }>;

const TICK_MS = 20_000;
const BATCH = 100;
const MAX_ATTEMPTS = 10;
export const RENEWAL_DAYS = 60;

const bfBase = () => (process.env.BF_SERVER_URL || "https://server.boreal.financial").replace(/\/+$/, "");
export const defaultPost: Post = async (events) => {
  const token = String(process.env.BACKEND_SERVICE_TOKEN ?? "").trim();
  if (!token) return { ok: false, status: 0, body: { error: "BACKEND_SERVICE_TOKEN is not set" } };
  const r = await fetch(`${bfBase()}/api/service/automation-events`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Silo": "BI", "X-Backend-Token": token },
    body: JSON.stringify({ events }),
    signal: AbortSignal.timeout(30_000),
  });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
};

const APP_SQL = `
  SELECT a.id::text, coalesce(nullif(btrim(a.first_name), ''), split_part(coalesce(a.guarantor_name, c.full_name, ''), ' ', 1)) AS first_name,
         coalesce(a.last_name, '') AS last_name, coalesce(nullif(btrim(a.guarantor_name), ''), btrim(concat_ws(' ', a.first_name, a.last_name)), c.full_name) AS full_name,
         coalesce(a.guarantor_email, a.data->>'email', c.email) AS email, coalesce(a.guarantor_phone, a.applicant_phone_e164, c.phone_e164) AS phone,
         coalesce(a.business_name, a.company_name) AS business_name, a.loan_amount, a.lender_name, a.annual_premium, a.coverage_amount,
         upper(coalesce(a.country, 'US')) AS country, a.source, coalesce(a.status, a.stage::text) AS stage, a.application_code, a.public_id,
         a.primary_contact_id::text AS bi_contact_id, c.owner_user_id::text AS owner_id
    FROM bi_applications a LEFT JOIN bi_contacts c ON c.id = a.primary_contact_id
   WHERE a.id = ANY($1::uuid[])`;
const CONTACT_SQL = `
  SELECT c.id::text, coalesce(nullif(btrim(c.first_name), ''), split_part(coalesce(c.full_name, ''), ' ', 1)) AS first_name, coalesce(c.last_name, '') AS last_name,
         c.full_name, c.email, c.phone_e164 AS phone, coalesce(c.organization_name, co.operating_name, co.legal_name) AS business_name, c.title AS job_title,
         c.outreach_stage AS stage, c.owner_user_id::text AS owner_id, c.tags, c.state, c.country, c.source_first AS source,
         coalesce(c.outreach_segment, c.icp_segment, CASE WHEN c.promoted_lender_id IS NOT NULL THEN 'lender' END) AS contact_type, c.id::text AS bi_contact_id
    FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id
   WHERE c.id = ANY($1::uuid[])`;

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** One batch: read, describe, send, mark. Returns how many were sent. */
export async function runOutboxTick(db: Db = pool as any, post: Post = defaultPost): Promise<{ sent: number; failed: number }> {
  const { rows } = await db.query(
    `SELECT id, trigger, subject_type, subject_id::text AS subject_id, from_stage, to_stage, extra
       FROM bi_automation_outbox WHERE sent_at IS NULL AND attempts < $1 ORDER BY id LIMIT $2`, [MAX_ATTEMPTS, BATCH]);
  if (!rows.length) return { sent: 0, failed: 0 };
  const appIds = [...new Set(rows.filter((r) => r.subject_type === "application").map((r) => r.subject_id))];
  const contactIds = [...new Set(rows.filter((r) => r.subject_type === "contact").map((r) => r.subject_id))];
  const apps = new Map<string, any>();
  const contacts = new Map<string, any>();
  if (appIds.length) for (const a of (await db.query(APP_SQL, [appIds])).rows) apps.set(a.id, a);
  if (contactIds.length) for (const c of (await db.query(CONTACT_SQL, [contactIds])).rows) contacts.set(c.id, c);

  const events = rows.map((r) => {
    const f = (r.subject_type === "application" ? apps.get(r.subject_id) : contacts.get(r.subject_id)) ?? {};
    const { id: _id, ...facts } = f;
    const data: Record<string, unknown> = { ...facts, ...(r.extra && typeof r.extra === "object" ? r.extra : {}) };
    for (const k of ["loan_amount", "annual_premium", "coverage_amount", "days_left"]) if (k in data) data[k] = num(data[k]);
    if (data.full_name === null || data.full_name === "") data.full_name = data.business_name ?? "the client";
    return { trigger: r.trigger, subject: { type: r.subject_type, id: r.subject_id }, from_stage: r.from_stage, to_stage: r.to_stage, data };
  });
  const ids = rows.map((r) => r.id);
  let res: Awaited<ReturnType<Post>>;
  try { res = await post(events); } catch (err) { res = { ok: false, status: 0, body: { error: (err as Error)?.message ?? String(err) } }; }
  if (!res.ok) {
    await db.query(`UPDATE bi_automation_outbox SET attempts = attempts + 1, last_error = $2 WHERE id = ANY($1::bigint[])`,
      [ids, `BF-Server ${res.status}: ${JSON.stringify(res.body ?? {}).slice(0, 300)}`]);
    logger.warn({ status: res.status, count: ids.length }, "automation_outbox_send_failed");
    return { sent: 0, failed: ids.length };
  }
  const rejected = new Set<number>((Array.isArray(res.body?.rejected) ? res.body.rejected : []).map(Number));
  const bad = ids.filter((_id, i) => rejected.has(i));
  await db.query(`UPDATE bi_automation_outbox SET sent_at = now(), attempts = attempts + 1 WHERE id = ANY($1::bigint[])`, [ids]);
  if (bad.length) await db.query(`UPDATE bi_automation_outbox SET last_error = 'rejected by BF-Server' WHERE id = ANY($1::bigint[])`, [bad]);
  return { sent: ids.length - bad.length, failed: bad.length };
}

/** Active policies that renew in RENEWAL_DAYS days or fewer: one event per policy per expiry date. */
export async function queueRenewals(db: Db = pool as any): Promise<number> {
  const r = await db.query(
    `INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, extra, dedupe_key)
     SELECT 'bi.policy.renewal_due', 'application', p.application_id, jsonb_build_object('days_left', p.expiry_date - current_date),
            'renewal:' || p.id::text || ':' || p.expiry_date::text
       FROM bi_policies p JOIN bi_applications a ON a.id = p.application_id
      WHERE p.status = 'active' AND p.expiry_date IS NOT NULL AND p.expiry_date >= current_date
        AND p.expiry_date <= current_date + $1::int AND coalesce(a.is_demo, false) = false
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`, [RENEWAL_DAYS]);
  return r.rowCount ?? 0;
}

export function startAutomationOutbox(): void {
  let busy = false;
  let lastRenewalDay = "";
  setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      try {
        const today = new Date().toISOString().slice(0, 10);
        if (today !== lastRenewalDay) {
          lastRenewalDay = today;
          await queueRenewals();
          await pool.query(`DELETE FROM bi_automation_outbox WHERE sent_at < now() - interval '30 days'`);
        }
        for (let i = 0; i < 5; i += 1) {
          const { sent, failed } = await runOutboxTick();
          if (sent + failed < BATCH) break;
        }
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err) }, "automation_outbox_tick_failed");
      } finally {
        busy = false;
      }
    })();
  }, TICK_MS).unref?.();
}
