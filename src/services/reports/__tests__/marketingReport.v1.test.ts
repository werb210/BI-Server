import { describe, it, expect } from "vitest";
import { marketingReport, windowDays } from "../marketingReport";

// Answers by SQL content, not call order.
const db = {
  query: async (sql: string) => {
    if (sql.includes("GROUP BY a.done_by")) return { rows: [{ user_id: "u1", name: "Andrew", invites: 10, accepted: 4, messages: 6, replies: 2 }] };
    if (sql.includes("FROM bi_li_sequences s")) return { rows: [{ id: "s1", name: "Lenders", status: "active", invites: 10, accepted: 4, messages: 6, replies: 2 }] };
    if (sql.includes("FROM bi_marketing_send_jobs j")) return { rows: [{ id: "j1", subject: "PGI", status: "completed", sent_at: "2026-12-20T00:00:00Z", total: 200, delivered: 190, opened: 57, clicked: 19, bounced: 10, unsubscribed: 1 }] };
    if (sql.includes("FROM bi_engagement e\n       JOIN bi_contacts c")) return { rows: [{ company: "First Bank", contacts: 3, opened: 2, clicked: 1, replied: 1, meetings: 0, signed_up: 0, last_activity: null }] };
    if (sql.includes("FROM bi_pgi_register")) return { rows: [{ n: 4 }] };
    if (sql.includes("AS unanswered")) return { rows: [{ unanswered: 0 }] };
    return { rows: [{ sent: 0 }] };
  },
};

describe("BI marketing report", () => {
  it("adds up LinkedIn, email, lenders and the funnel", async () => {
    const r = await marketingReport(db, 30);
    expect(r.linkedin.totals).toEqual({ invites: 10, accepted: 4, messages: 6, replies: 2, acceptance_rate: 40 });
    expect(r.linkedin.byPerson[0].name).toBe("Andrew");
    expect(r.email.campaigns[0]).toMatchObject({ sent: 200, open_rate: 30, click_rate: 10 });
    expect(r.email.totals.campaigns).toBe(1);
    expect(r.lenders[0].company).toBe("First Bank");
    expect(r.funnel.registered).toBe(4);
  });
  it("keeps the window between 1 and 730 days", () => {
    expect(windowDays("90")).toBe(90);
    expect(windowDays("0")).toBe(30);
    expect(windowDays("abc")).toBe(30);
    expect(windowDays("9999")).toBe(30);
  });
});
