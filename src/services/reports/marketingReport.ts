// BI_SERVER_MARKETING_REPORTS_v1 (Todd 2026-12-23: "We have no marketing reports" in the BI silo).
// One read for the four BI marketing report cards: LinkedIn outreach, email campaigns, the outreach funnel and
// lender engagement. Every figure is limited to the last N days. Read-only.
import { funnel } from "../engagement/engagement";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export function windowDays(v: unknown, fallback = 30): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 730 ? n : fallback;
}

const num = (v: unknown) => Number(v ?? 0) || 0;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : 0);

export async function linkedinReport(db: Db, days: number) {
  const since = `now() - ($1::int * interval '1 day')`;
  const [people, seqs] = await Promise.all([
    db.query(
      `SELECT a.done_by AS user_id, COALESCE(MAX(st.name), MAX(ua.user_name)) AS name,
              count(*) FILTER (WHERE a.kind = 'invite' AND a.outcome = 'sent')::int AS invites,
              count(DISTINCT a.contact_id) FILTER (WHERE a.kind = 'accept')::int AS accepted,
              count(*) FILTER (WHERE a.kind IN ('message','inmail','email') AND a.outcome = 'sent')::int AS messages,
              count(DISTINCT a.contact_id) FILTER (WHERE a.kind = 'reply')::int AS replies
         FROM bi_li_actions a
         LEFT JOIN bi_li_staff st ON st.user_id = a.done_by
         LEFT JOIN bi_li_unipile_accounts ua ON ua.user_id = a.done_by
        WHERE a.done_at >= ${since} AND a.done_by IS NOT NULL
        GROUP BY a.done_by ORDER BY invites DESC`, [days]),
    db.query(
      `SELECT s.id::text AS id, s.name, s.status,
              count(*) FILTER (WHERE a.kind = 'invite' AND a.outcome = 'sent')::int AS invites,
              count(DISTINCT a.contact_id) FILTER (WHERE a.kind = 'accept')::int AS accepted,
              count(*) FILTER (WHERE a.kind IN ('message','inmail','email') AND a.outcome = 'sent')::int AS messages,
              count(DISTINCT a.contact_id) FILTER (WHERE a.kind = 'reply')::int AS replies
         FROM bi_li_sequences s
         JOIN bi_li_actions a ON a.sequence_id = s.id AND a.done_at >= ${since}
        GROUP BY s.id ORDER BY invites DESC`, [days]),
  ]);
  const shape = (r: any) => ({ ...r, invites: num(r.invites), accepted: num(r.accepted), messages: num(r.messages), replies: num(r.replies), acceptance_rate: pct(num(r.accepted), num(r.invites)) });
  const byPerson = people.rows.map((r) => ({ ...shape(r), name: r.name ?? "Someone on the team" }));
  const bySequence = seqs.rows.map(shape);
  const totals = bySequence.reduce((t, r) => ({ invites: t.invites + r.invites, accepted: t.accepted + r.accepted, messages: t.messages + r.messages, replies: t.replies + r.replies }), { invites: 0, accepted: 0, messages: 0, replies: 0 });
  return { totals: { ...totals, acceptance_rate: pct(totals.accepted, totals.invites) }, byPerson, bySequence };
}

export async function emailReport(db: Db, days: number) {
  const { rows } = await db.query(
    `SELECT j.id::text AS id, j.subject, j.status, COALESCE(j.completed_at, j.started_at, j.scheduled_at) AS sent_at, j.total,
            count(DISTINCT ev.email) FILTER (WHERE ev.event_type = 'delivered')::int AS delivered,
            count(DISTINCT ev.email) FILTER (WHERE ev.event_type = 'open')::int AS opened,
            count(DISTINCT ev.email) FILTER (WHERE ev.event_type = 'click')::int AS clicked,
            count(DISTINCT ev.email) FILTER (WHERE ev.event_type IN ('bounce','dropped'))::int AS bounced,
            count(DISTINCT ev.email) FILTER (WHERE ev.event_type IN ('unsubscribe','group_unsubscribe','spamreport'))::int AS unsubscribed
       FROM bi_marketing_send_jobs j
       LEFT JOIN bi_marketing_send_events ev ON ev.job_id = j.id::text
      WHERE j.status IN ('completed','running') AND COALESCE(j.completed_at, j.started_at, j.scheduled_at) >= now() - ($1::int * interval '1 day')
      GROUP BY j.id ORDER BY sent_at DESC LIMIT 50`, [days]);
  const campaigns = rows.map((r) => {
    const sent = Math.max(num(r.total), num(r.delivered));
    return {
      id: r.id, subject: r.subject, status: r.status, sent_at: r.sent_at ? new Date(r.sent_at).toISOString() : null,
      sent, delivered: num(r.delivered), opened: num(r.opened), clicked: num(r.clicked), bounced: num(r.bounced), unsubscribed: num(r.unsubscribed),
      open_rate: pct(num(r.opened), num(r.delivered) || sent), click_rate: pct(num(r.clicked), num(r.delivered) || sent),
    };
  });
  const t = campaigns.reduce((a, c) => ({ sent: a.sent + c.sent, delivered: a.delivered + c.delivered, opened: a.opened + c.opened, clicked: a.clicked + c.clicked, bounced: a.bounced + c.bounced, unsubscribed: a.unsubscribed + c.unsubscribed }),
    { sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, unsubscribed: 0 });
  return { totals: { ...t, campaigns: campaigns.length, open_rate: pct(t.opened, t.delivered || t.sent), click_rate: pct(t.clicked, t.delivered || t.sent) }, campaigns };
}

export async function lenderEngagementReport(db: Db, days: number) {
  const { rows } = await db.query(
    `SELECT COALESCE(NULLIF(btrim(co.legal_name), ''), NULLIF(btrim(c.organization_name), '')) AS company,
            count(*)::int AS contacts,
            count(*) FILTER (WHERE e.opened_at IS NOT NULL)::int AS opened,
            count(*) FILTER (WHERE e.clicked_at IS NOT NULL)::int AS clicked,
            count(*) FILTER (WHERE e.replied_at IS NOT NULL)::int AS replied,
            count(*) FILTER (WHERE e.booked_at IS NOT NULL OR e.met_at IS NOT NULL)::int AS meetings,
            count(*) FILTER (WHERE e.signed_up_at IS NOT NULL)::int AS signed_up,
            max(GREATEST(e.opened_at, e.clicked_at, e.replied_at, e.booked_at, e.met_at)) AS last_activity
       FROM bi_engagement e
       JOIN bi_contacts c ON c.id = e.contact_id
       LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE GREATEST(e.sent_at, e.opened_at, e.clicked_at, e.replied_at, e.booked_at, e.met_at) >= now() - ($1::int * interval '1 day')
      GROUP BY 1
     HAVING COALESCE(NULLIF(btrim(co.legal_name), ''), NULLIF(btrim(c.organization_name), '')) IS NOT NULL
      ORDER BY (count(*) FILTER (WHERE e.signed_up_at IS NOT NULL) * 50
              + count(*) FILTER (WHERE e.booked_at IS NOT NULL OR e.met_at IS NOT NULL) * 20
              + count(*) FILTER (WHERE e.replied_at IS NOT NULL) * 10
              + count(*) FILTER (WHERE e.clicked_at IS NOT NULL) * 3
              + count(*) FILTER (WHERE e.opened_at IS NOT NULL)) DESC, 2 DESC
      LIMIT 25`, [days]);
  return {
    lenders: rows.map((r) => ({
      company: r.company, contacts: num(r.contacts), opened: num(r.opened), clicked: num(r.clicked), replied: num(r.replied),
      meetings: num(r.meetings), signed_up: num(r.signed_up), last_activity: r.last_activity ? new Date(r.last_activity).toISOString() : null,
    })),
  };
}

export async function marketingReport(db: Db, days: number) {
  const since = new Date(Date.now() - days * 86_400_000);
  const [linkedin, email, lenders, fun, reg] = await Promise.all([
    linkedinReport(db, days), emailReport(db, days), lenderEngagementReport(db, days), funnel(db as any, since),
    db.query(`SELECT count(*)::int AS n FROM bi_pgi_register WHERE registered_at >= now() - ($1::int * interval '1 day')`, [days]),
  ]);
  return { days, linkedin, email, lenders: lenders.lenders, funnel: { ...fun, registered: num(reg.rows[0]?.n) } };
}
