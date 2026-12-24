// BI_SERVER_PARTNER_STATEMENTS_v1 (Todd 2026-12-24, feature 9) - early each month every signed lender partner that has
// referred at least one application gets a statement for the month before: each application they sent and where it is,
// and totals (month and year to date, policies bound). Activity only - no fee or commission figures (PGI America sets
// and pays partner terms). One statement per partner per month (bi_partner_statements). Weekdays, from 9 am Alberta.
import { pool } from "../db";
import { logger } from "../platform/logger";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
type Send = (to: string, subject: string, text: string, html: string) => Promise<unknown>;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const STATUS: Record<string, string> = {
  created: "Started", in_progress: "In progress", document_review: "Documents in review", ready_for_submission: "Ready to submit",
  submitted: "Submitted", sent_to_pgi: "Submitted", under_review: "Under review", information_required: "Information needed",
  approved: "Approved", declined: "Declined", policy_issued: "Policy issued",
};
export const statusLabel = (s: string | null | undefined) => STATUS[String(s ?? "")] ?? "In progress";

/** The statement month (first day of last month) when today is the 1st-5th, a weekday, 9 am-5 pm Alberta; else null. */
export function statementMonth(now: Date): string | null {
  const t = new Date(now.getTime() - 6 * 3_600_000);
  if (t.getUTCDate() > 5 || t.getUTCDay() === 0 || t.getUTCDay() === 6 || t.getUTCHours() < 9 || t.getUTCHours() >= 17) return null;
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
}

export function statementEmail(company: string, monthLabel: string, apps: Array<{ business: string; status: string; created_at: string }>, ytd: { referrals: number; bound: number }) {
  const subject = `Your PGI activity for ${monthLabel}`;
  const rows = apps.map((a) => `<tr><td style="padding:4px 12px 4px 0">${esc(a.business)}</td><td style="padding:4px 12px 4px 0">${esc(a.status)}</td><td>${esc(new Date(a.created_at).toLocaleDateString("en-US"))}</td></tr>`).join("");
  const html = `<p>Hello ${esc(company)} team,</p><p>Here is your personal guarantee insurance activity with Boreal Risk Management for ${esc(monthLabel)}.</p>`
    + (apps.length ? `<table><tr><th align="left">Business</th><th align="left">Status</th><th align="left">Referred</th></tr>${rows}</table>` : `<p>No new applications this month.</p>`)
    + `<p>Year to date: ${ytd.referrals} application${ytd.referrals === 1 ? "" : "s"} referred, ${ytd.bound} polic${ytd.bound === 1 ? "y" : "ies"} issued.</p><p>Questions? Just reply to this email.</p><p>Boreal Risk Management</p>`;
  const text = `Hello ${company} team,\n\nYour PGI activity for ${monthLabel}:\n\n` + (apps.length ? apps.map((a) => `- ${a.business}: ${a.status}`).join("\n") : "No new applications this month.")
    + `\n\nYear to date: ${ytd.referrals} referred, ${ytd.bound} issued.\n\nBoreal Risk Management`;
  return { subject, html, text };
}

export async function runPartnerStatements(db: Db = pool as any, now = new Date(), send?: Send): Promise<number> {
  const month = statementMonth(now);
  if (!month) return 0;
  const monthLabel = new Date(month + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const doSend: Send = send ?? (async (to, subject, text, html) => {
    const { sendBiMarketingEmail } = await import("../services/biSendgridService");
    return sendBiMarketingEmail({ to, subject, text, html, transactional: true });
  });
  const partners = (await db.query(
    `SELECT l.id::text, l.company_name, coalesce(nullif(btrim(l.contact_email), ''), (SELECT c.email FROM bi_lender_login_contacts c WHERE c.lender_id = l.id AND c.is_active AND c.email IS NOT NULL ORDER BY (c.role = 'primary') DESC LIMIT 1)) AS email
       FROM bi_lenders l
      WHERE l.on_partner_list AND l.is_active AND NOT coalesce(l.is_demo, false)
        AND EXISTS (SELECT 1 FROM bi_applications a WHERE (a.lender_id = l.id OR a.created_by_lender_id = l.id) AND NOT coalesce(a.is_demo, false))
        AND NOT EXISTS (SELECT 1 FROM bi_partner_statements s WHERE s.month = $1::date AND s.lender_id = l.id)`, [month])).rows;
  let sent = 0;
  for (const p of partners) {
    if (!p.email || !String(p.email).includes("@")) continue;
    const apps = (await db.query(
      `SELECT coalesce(nullif(a.business_name, ''), a.company_name, 'Business') AS business, coalesce(a.status, a.stage::text) AS status, a.created_at
         FROM bi_applications a WHERE (a.lender_id = $1::uuid OR a.created_by_lender_id = $1::uuid) AND NOT coalesce(a.is_demo, false)
          AND a.created_at >= $2::date AND a.created_at < ($2::date + interval '1 month') ORDER BY a.created_at`, [p.id, month])).rows;
    const ytd = (await db.query(
      `SELECT count(*)::int AS referrals, count(*) FILTER (WHERE a.policy_bound_at IS NOT NULL)::int AS bound FROM bi_applications a
        WHERE (a.lender_id = $1::uuid OR a.created_by_lender_id = $1::uuid) AND NOT coalesce(a.is_demo, false)
          AND a.created_at >= date_trunc('year', $2::date)`, [p.id, month])).rows[0] ?? { referrals: 0, bound: 0 };
    const claim = await db.query(`INSERT INTO bi_partner_statements (month, lender_id, sent_to, referrals) VALUES ($1::date, $2::uuid, $3, $4) ON CONFLICT DO NOTHING RETURNING lender_id`,
      [month, p.id, p.email, apps.length]);
    if (!claim.rows.length) continue;
    const m = statementEmail(String(p.company_name ?? "Partner"), monthLabel, apps.map((a) => ({ ...a, status: statusLabel(a.status) })), ytd);
    try { await doSend(String(p.email), m.subject, m.text, m.html); sent += 1; }
    catch (err) {
      logger.warn({ err: (err as Error)?.message, lender: p.id }, "partner_statement_send_failed");
      await db.query(`DELETE FROM bi_partner_statements WHERE month = $1::date AND lender_id = $2::uuid`, [month, p.id]);
    }
  }
  return sent;
}

export function startPartnerStatements(): void {
  setInterval(() => { void runPartnerStatements().catch((err) => logger.warn({ err: (err as Error)?.message }, "partner_statements_tick_failed")); }, 30 * 60_000).unref?.();
}
