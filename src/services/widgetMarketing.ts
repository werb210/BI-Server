// BI_SERVER_MARKETING_WIDGET_v1 (Todd 2026-12-15) - the figures for the iPad "Boreal Marketing" widget: PGI register,
// follow-ups waiting, engagement today, LinkedIn left today, and the Friday registration email.
import type { Db } from "./pgiRegister/register";
import { myCounts, myProfile } from "./linkedin/sequences";

const TZ = "America/Regina"; // Alberta winter time; never America/Edmonton in server code

export type MarketingWidget = {
  registered: number; registeredThisWeek: number;
  followUps: number; followUpsOverdue: number;
  engagedToday: number;
  linkedinStepsLeft: number; linkedinInvitesLeft: number;
  fridayEmailOn: boolean; fridayEmailLastSent: string | null; fridayEmailNext: string | null;
  nextFollowUp: { contactId: string; name: string | null; company: string | null; dueAt: string } | null;
  asOf: string;
};

/** The next Friday at 9 am Alberta time (today if it is Friday before 9 am). */
export function nextFriday9(now: Date): Date {
  const local = new Date(now.toLocaleString("en-US", { timeZone: TZ }));
  const offsetMs = now.getTime() - local.getTime();
  const d = new Date(local);
  const add = (5 - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + add); d.setHours(9, 0, 0, 0);
  if (d.getTime() <= local.getTime()) d.setDate(d.getDate() + 7);
  return new Date(d.getTime() + offsetMs);
}

export async function marketingWidget(db: Db, me: { id: string | null; name: string | null }, now = new Date()): Promise<MarketingWidget> {
  const today = `(date_trunc('day', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}')`;
  const [reg, fu, eng, li, wk, nxt] = await Promise.all([
    db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE registered_at >= now() - interval '7 days')::int AS week FROM bi_pgi_register`),
    db.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE follow_up_due_at < now())::int AS overdue FROM bi_engagement WHERE follow_up_due_at IS NOT NULL`),
    db.query(`SELECT (SELECT count(*) FROM bi_engagement WHERE clicked_at >= ${today} OR replied_at >= ${today} OR booked_at >= ${today})::int
                   + (SELECT count(*) FROM bi_partner_intakes WHERE opened_at >= ${today} OR submitted_at >= ${today})::int
                   + (SELECT count(*) FROM bi_li_actions WHERE kind = 'accept' AND outcome = 'accepted' AND done_at >= ${today})::int AS n`),
    myCounts(db as any, me as any), // the same count the LinkedIn session uses
    db.query(`SELECT w.enabled, w.to_address, (SELECT max(sent_at) FROM bi_pgi_register_sends WHERE NOT is_test) AS last
                FROM bi_pgi_register_weekly w WHERE w.id = 1`),
    db.query(`SELECT e.contact_id::text, c.full_name, coalesce(co.legal_name, c.organization_name) AS company, e.follow_up_due_at
                FROM bi_engagement e JOIN bi_contacts c ON c.id = e.contact_id LEFT JOIN bi_companies co ON co.id = c.company_id
               WHERE e.follow_up_due_at IS NOT NULL ORDER BY e.follow_up_due_at LIMIT 1`),
  ]);
  const prof = await myProfile(db as any, me as any);

  const w = wk.rows[0];
  const on = !!(w?.enabled && w?.to_address);
  const n = nxt.rows[0];
  return {
    registered: reg.rows[0]?.total ?? 0, registeredThisWeek: reg.rows[0]?.week ?? 0,
    followUps: fu.rows[0]?.n ?? 0, followUpsOverdue: fu.rows[0]?.overdue ?? 0,
    engagedToday: eng.rows[0]?.n ?? 0,
    linkedinStepsLeft: Math.max(0, prof.actions_per_day - li.today),
    linkedinInvitesLeft: Math.max(0, prof.invites_per_day - li.invitesToday),
    fridayEmailOn: on,
    fridayEmailLastSent: w?.last ? new Date(w.last).toISOString() : null,
    fridayEmailNext: on ? nextFriday9(now).toISOString() : null,
    nextFollowUp: n ? { contactId: n.contact_id, name: n.full_name ?? null, company: n.company ?? null, dueAt: new Date(n.follow_up_due_at).toISOString() } : null,
    asOf: now.toISOString(),
  };
}
