// BI_SERVER_PARTNER_STATEMENTS_v1
import { describe, expect, it, vi } from "vitest";
import { runPartnerStatements, statementEmail, statementMonth } from "../partnerStatements";

describe("monthly partner statements", () => {
  it("runs only early in the month on a weekday during the day, for last month", () => {
    expect(statementMonth(new Date("2027-01-04T16:00:00Z"))).toBe("2026-12-01");
    expect(statementMonth(new Date("2027-01-02T16:00:00Z"))).toBeNull(); // Saturday
    expect(statementMonth(new Date("2027-01-08T16:00:00Z"))).toBeNull();
    expect(statementMonth(new Date("2027-01-04T13:00:00Z"))).toBeNull(); // 7 am
  });
  it("sends each partner one statement with their applications and no money figures", async () => {
    const db = { query: vi.fn(async (sql: string) => {
      if (sql.includes("FROM bi_lenders l")) return { rows: [{ id: "l1", company_name: "A Bank", email: "jo@abank.com" }] };
      if (sql.includes("ORDER BY a.created_at")) return { rows: [{ business: "Acme <Co>", status: "policy_issued", created_at: "2026-12-10" }] };
      if (sql.includes("date_trunc('year'")) return { rows: [{ referrals: 4, bound: 1 }] };
      if (sql.includes("INSERT INTO bi_partner_statements")) return { rows: [{ lender_id: "l1" }] };
      return { rows: [] };
    }) };
    const send = vi.fn(async () => ({}));
    expect(await runPartnerStatements(db as any, new Date("2027-01-04T16:00:00Z"), send)).toBe(1);
    const [to, subject, text, html] = send.mock.calls[0] as any;
    expect(to).toBe("jo@abank.com");
    expect(subject).toBe("Your PGI activity for December 2026");
    expect(html).toContain("Acme &lt;Co&gt;");
    expect(text).toContain("Policy issued");
    expect(html).not.toMatch(/\$|commission|fee/i);
  });
  it("says so when there was nothing new", () => {
    expect(statementEmail("A Bank", "December 2026", [], { referrals: 0, bound: 0 }).html).toContain("No new applications this month.");
  });
});
