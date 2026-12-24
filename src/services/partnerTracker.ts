// BI_SERVER_PARTNER_TRACKER_v1 (Todd 2026-12-24, feature 8) - every lender or bank on its way to selling PGI, in one list:
// before sign-up from the outreach pipeline (replied -> call -> demo), after sign-up from the partner list
// (signed -> trained -> first referral -> active, or quiet when referrals stop). Each row says how long it has sat there.
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

export const PARTNER_STAGES = ["signed", "trained", "first_referral", "active", "quiet"] as const;
export type PartnerStage = (typeof PARTNER_STAGES)[number];
export const ACTIVE_DAYS = 60;
const DAY = 86_400_000;

/** One recent referral = first referral; two or more with one in the last 60 days = active; none in 60 days = quiet. */
export function partnerStage(r: { trained_at?: Date | string | null; first_referral_at?: Date | string | null; last_referral_at?: Date | string | null; referrals_total?: number | null }, now: Date): PartnerStage {
  const last = r.last_referral_at ?? r.first_referral_at;
  if (last) {
    if (now.getTime() - new Date(last).getTime() > ACTIVE_DAYS * DAY) return "quiet";
    return Number(r.referrals_total ?? 1) >= 2 ? "active" : "first_referral";
  }
  return r.trained_at ? "trained" : "signed";
}

export const NEXT_STEP: Record<PartnerStage, string> = {
  signed: "Book their training call",
  trained: "Ask for their first referral",
  first_referral: "Thank them and ask for the next one",
  active: "Keep in touch",
  quiet: "Check in - no referral in 60 days",
};

export async function partnerTracker(db: Db, now = new Date()) {
  const partners = (await db.query(
    `SELECT l.id::text, l.company_name, l.contact_full_name, l.contact_email, l.country,
            coalesce(l.agreement_signed_at, l.created_at) AS signed_at, l.trained_at,
            min(a.created_at) AS first_referral_at, max(a.created_at) AS last_referral_at,
            count(a.id) FILTER (WHERE a.created_at > now() - interval '90 days')::int AS referrals_90d,
            count(a.id)::int AS referrals_total,
            count(a.id) FILTER (WHERE a.policy_bound_at IS NOT NULL)::int AS policies
       FROM bi_lenders l
       LEFT JOIN bi_applications a ON (a.lender_id = l.id OR a.created_by_lender_id = l.id) AND coalesce(a.is_demo, false) = false
      WHERE l.on_partner_list = true AND l.is_active = true AND coalesce(l.is_demo, false) = false
      GROUP BY l.id
      ORDER BY l.company_name`)).rows.map((r) => {
    const stage = partnerStage(r, now);
    const since = stage === "signed" ? r.signed_at : stage === "trained" ? r.trained_at : stage === "first_referral" ? r.first_referral_at : r.last_referral_at;
    return { ...r, stage, next_step: NEXT_STEP[stage], days_in_stage: since ? Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / DAY)) : null };
  });
  // Before sign-up: lender and bank contacts in the outreach pipeline (bi_engagement), counted by stage.
  const funnel = (await db.query(
    `SELECT e.stage, count(*)::int AS n FROM bi_engagement e
      WHERE e.stage IN ('replied', 'responded', 'follow_up', 'initial_call', 'demo', 'signed_up') GROUP BY e.stage`)).rows;
  const before: Record<string, number> = { replied: 0, initial_call: 0, demo: 0 };
  for (const f of funnel) {
    const k = ["replied", "responded", "follow_up"].includes(f.stage) ? "replied" : f.stage === "signed_up" ? null : f.stage;
    if (k) before[k] = (before[k] ?? 0) + Number(f.n);
  }
  const after: Record<PartnerStage, number> = { signed: 0, trained: 0, first_referral: 0, active: 0, quiet: 0 };
  for (const p of partners) after[p.stage as PartnerStage] += 1;
  return { funnel: { ...before, ...after }, partners };
}
