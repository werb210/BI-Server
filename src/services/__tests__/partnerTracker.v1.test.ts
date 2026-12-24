// BI_SERVER_PARTNER_TRACKER_v1
import { describe, expect, it, vi } from "vitest";
import { partnerStage, partnerTracker } from "../partnerTracker";

const now = new Date("2026-12-24T18:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

describe("partner stage", () => {
  it("goes signed -> trained -> first referral -> active, and quiet after 60 days without one", () => {
    expect(partnerStage({}, now)).toBe("signed");
    expect(partnerStage({ trained_at: daysAgo(3) }, now)).toBe("trained");
    expect(partnerStage({ first_referral_at: daysAgo(20), last_referral_at: daysAgo(2), referrals_total: 3 }, now)).toBe("active");
    expect(partnerStage({ first_referral_at: daysAgo(2) }, now)).toBe("first_referral");
    expect(partnerStage({ first_referral_at: daysAgo(90), last_referral_at: daysAgo(61) }, now)).toBe("quiet");
  });
});

describe("tracker", () => {
  it("counts the funnel before and after sign-up and gives each partner a next step", async () => {
    const db = { query: vi.fn(async (sql: string) => {
      if (sql.includes("FROM bi_lenders l")) return { rows: [
        { id: "1", company_name: "A Bank", signed_at: daysAgo(10), trained_at: null, first_referral_at: null, last_referral_at: null },
        { id: "2", company_name: "B Bank", signed_at: daysAgo(40), trained_at: daysAgo(30), first_referral_at: daysAgo(25), last_referral_at: daysAgo(5), referrals_total: 2 },
      ] };
      if (sql.includes("FROM bi_engagement")) return { rows: [{ stage: "replied", n: 4 }, { stage: "follow_up", n: 1 }, { stage: "demo", n: 2 }] };
      return { rows: [] };
    }) };
    const t = await partnerTracker(db as any, now);
    expect(t.funnel).toMatchObject({ replied: 5, initial_call: 0, demo: 2, signed: 1, active: 1 });
    expect(t.partners[0]).toMatchObject({ stage: "signed", next_step: "Book their training call", days_in_stage: 10 });
    expect(t.partners[1]).toMatchObject({ stage: "active", days_in_stage: 5 });
  });
});
