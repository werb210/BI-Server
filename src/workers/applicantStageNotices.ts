// BI_SERVER_APPLICANT_STAGE_NOTICES_v1 (Todd 2026-12-23) - tells a US PGI applicant when their file moves: a push to
// the Boreal Risk Management app (when they have it) and one email. It compares each recent application's headline
// (the same words the app shows) with the last one it told them about, stored in data.client_notice_key. An
// application seen for the first time is only recorded, never announced, so switching this on sends nothing old.
import { pool } from "../db";
import { logger } from "../platform/logger";
import { buildApplicantProgress } from "../services/biApplicantProgress";

const TICK_MS = 10 * 60 * 1000;
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export type NoticeDeps = {
  push: (applicationId: string, title: string, body: string, key: string) => Promise<unknown>;
  email: (to: string, subject: string, text: string, html: string) => Promise<unknown>;
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

export function noticeEmail(name: string | null, business: string | null, headline: string, detail: string) {
  const hi = name ? `Hi ${name.split(/\s+/)[0]},` : "Hello,";
  const about = business ? ` for ${business}` : "";
  const text = `${hi}\n\nAn update on your Personal Guarantee Insurance application${about}:\n\n${headline}\n${detail}\n\nOpen the Boreal Risk Management app to see the details.\n\nBoreal Risk Management`;
  const html = `<p>${esc(hi)}</p><p>An update on your Personal Guarantee Insurance application${esc(about)}:</p><p><strong>${esc(headline)}</strong><br>${esc(detail)}</p><p>Open the Boreal Risk Management app to see the details.</p><p>Boreal Risk Management</p>`;
  return { subject: `Your PGI application: ${headline}`, text, html };
}

export async function runStageNoticeTick(db: Db = pool as any, deps: NoticeDeps = defaultDeps): Promise<{ recorded: number; notified: number }> {
  const r = await db.query(
    `SELECT id::text, public_id, stage::text AS stage, status, updated_at, data->>'client_notice_key' AS last_key,
            COALESCE(guarantor_email, data->>'email') AS email,
            COALESCE(NULLIF(trim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), ''), guarantor_name, data->>'applicantName') AS name,
            COALESCE(NULLIF(business_name, ''), NULLIF(company_name, ''), data->>'businessName') AS business
       FROM bi_applications
      WHERE updated_at >= now() - interval '14 days'
        AND COALESCE(source, '') <> 'bf_pgi_referral'
        AND upper(COALESCE(country, 'US')) NOT IN ('CA', 'CAN', 'CANADA')
        AND COALESCE(status, '') NOT IN ('created', 'cancelled')
      ORDER BY updated_at DESC LIMIT 500`);
  let recorded = 0, notified = 0;
  for (const a of r.rows) {
    const p = buildApplicantProgress({ public_id: a.public_id, stage: a.stage, status: a.status, updated_at: a.updated_at });
    const key = p.headline;
    if (a.last_key === key) continue;
    await db.query(`UPDATE bi_applications SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{client_notice_key}', to_jsonb($2::text), true) WHERE id = $1::uuid`, [a.id, key]);
    if (a.last_key == null) { recorded++; continue; }
    notified++;
    await deps.push(a.id, p.headline, p.detail, key).catch(() => undefined);
    const to = String(a.email ?? "").trim();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      const m = noticeEmail(a.name ?? null, a.business ?? null, p.headline, p.detail);
      await deps.email(to, m.subject, m.text, m.html).catch((err) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "stage_notice_email_failed"));
    }
  }
  return { recorded, notified };
}

const defaultDeps: NoticeDeps = {
  async push(applicationId, title, body, key) {
    const { notifyBiApplicant } = await import("../services/push/biPushSender");
    return notifyBiApplicant({ applicationId, kind: "APPLICATION_UPDATE", title, body, dedupeKey: `stage:${key}` });
  },
  async email(to, subject, text, html) {
    const { sendBiMarketingEmail } = await import("../services/biSendgridService");
    return sendBiMarketingEmail({ to, subject, text, html, transactional: true });
  },
};

export function startApplicantStageNotices(): void {
  setInterval(() => {
    void runStageNoticeTick().then((r) => { if (r.notified) logger.info(r, "applicant_stage_notices_sent"); })
      .catch((err) => logger.error({ err: err instanceof Error ? err.message : String(err) }, "applicant_stage_notices_failed"));
  }, TICK_MS);
  logger.info({ tickMs: TICK_MS }, "applicantStageNotices worker started");
}
