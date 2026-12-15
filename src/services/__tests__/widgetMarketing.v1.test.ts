// BI_SERVER_MARKETING_WIDGET_v1
import { describe, it, expect, vi } from "vitest";
import { marketingWidget, nextFriday9 } from "../widgetMarketing";

function fakeDb() {
  return { query: vi.fn(async (sql: string) => {
    if (sql.includes("FROM bi_pgi_register_weekly")) return { rows: [{ enabled: true, to_address: "craig@pgi.test", last: "2026-12-18T15:00:00Z" }] };
    if (sql.includes("FROM bi_pgi_register")) return { rows: [{ total: 640, week: 12 }] };
    if (sql.includes("ORDER BY e.follow_up_due_at LIMIT 1")) return { rows: [{ contact_id: "c1", full_name: "Sam Lee", company: "Prairie Bank", follow_up_due_at: "2026-12-15T17:00:00Z" }] };
    if (sql.includes("FROM bi_engagement WHERE follow_up_due_at")) return { rows: [{ n: 5, overdue: 2 }] };
    if (sql.includes("AS n")) return { rows: [{ n: 7 }] };
    if (sql.includes("FROM bi_li_staff")) return { rows: [{ name: "Todd", invites_per_day: 10, actions_per_day: 40 }] };
    if (sql.includes("FROM bi_li_actions")) return { rows: [{ today: 15, invites_today: 4, invites_week: 20 }] };
    return { rows: [] };
  }) };
}

describe("marketing widget", () => {
  it("returns the register, follow-ups, today's engagement, LinkedIn left and the Friday email", async () => {
    const w = await marketingWidget(fakeDb() as any, { id: "u1", name: "Todd" }, new Date("2026-12-15T17:00:00Z"));
    expect(w).toMatchObject({ registered: 640, registeredThisWeek: 12, followUps: 5, followUpsOverdue: 2, engagedToday: 7,
      linkedinStepsLeft: 25, linkedinInvitesLeft: 6, fridayEmailOn: true, fridayEmailNext: "2026-12-18T15:00:00.000Z",
      nextFollowUp: { contactId: "c1", name: "Sam Lee", company: "Prairie Bank" } });
  });
  it("finds the next Friday 9 am in Alberta", () => {
    expect(nextFriday9(new Date("2026-12-15T17:00:00Z")).toISOString()).toBe("2026-12-18T15:00:00.000Z"); // Tuesday
    expect(nextFriday9(new Date("2026-12-18T14:00:00Z")).toISOString()).toBe("2026-12-18T15:00:00.000Z"); // Friday 8 am
    expect(nextFriday9(new Date("2026-12-18T16:00:00Z")).toISOString()).toBe("2026-12-25T15:00:00.000Z"); // Friday 10 am
  });
});
