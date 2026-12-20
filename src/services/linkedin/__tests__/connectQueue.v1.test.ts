// BI_SERVER_LINKEDIN_CONNECT_v1
import { describe, expect, it } from "vitest";
import { dailyQueue, fillWording, lenderCompanies, openUrlFor, saveConnectWording, setLinkedInStatus } from "../connectQueue";

function fakeDb(o: { week?: number; today?: number; rows?: any[]; companies?: any[] }) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return { calls, query: async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("interval '7 days'")) return { rows: [{ n: o.week ?? 0 }] };
    if (sql.includes("date_trunc('day'")) return { rows: [{ n: o.today ?? 0 }] };
    if (sql.includes("SELECT count(*)::int AS n FROM bi_contacts c")) return { rows: [{ n: (o.rows ?? []).length }] };
    if (sql.includes("ORDER BY rank")) return { rows: (o.rows ?? []).slice(0, Number(params[1])) };
    if (sql.includes("bi_linkedin_connect_settings") && sql.startsWith("SELECT")) return { rows: [] };
    if (sql.includes("INSERT INTO bi_linkedin_connect_settings")) return { rows: [] };
    if (sql.includes("UPDATE bi_contacts")) return { rows: [{ id: params[0], linkedin_status: params[1], linkedin_url: params[3], first_name: "Jane", full_name: "Jane Doe", organization_name: "First Bank", email: null }] };
    if (sql.includes("GROUP BY name")) return { rows: o.companies ?? [] };
    throw new Error("unexpected " + sql);
  } };
}

describe("PGI LinkedIn invite list", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `id${i}`, name: `Jane ${i}`, first_name: "Jane", title: "VP Lending", email: null, linkedin_url: null, company: "First Bank", rank: i < 3 ? 0 : 1 }));
  it("gives 15 a day, lenders and banks first, with the Boreal Risk Management note", async () => {
    const db = fakeDb({ rows });
    const q = await dailyQueue(db, { userKey: "u1", noEmail: true, myName: "Todd" });
    expect(q.items).toHaveLength(15);
    expect(q.items[0]).toMatchObject({ reason: "Lender or bank", company_name: "First Bank" });
    expect(q.items[0]!.note).toContain("Boreal Risk Management");
    expect(q.items[0]!.open_url).toContain("Jane%200%20First%20Bank");
    expect(db.calls.find((c) => c.sql.includes("ORDER BY rank"))!.params[0]).toBe(true); // no email only
    expect(q.noEmail).toBe(true);
  });
  it("stops at LinkedIn's weekly limit", async () => {
    expect((await dailyQueue(fakeDb({ rows, week: 100 }), { userKey: "u1" })).items).toHaveLength(0);
  });
  it("gives the first message when someone is marked connected", async () => {
    const r = await setLinkedInStatus(fakeDb({}), "00000000-0000-0000-0000-000000000001", "connected", "u1", null, "Todd Werboweski");
    expect(r?.message).toContain("Thanks for connecting, Jane");
    expect(r?.message).toContain("Todd Werboweski");
  });
  it("refuses a note over 200 characters and fills wording", async () => {
    await expect(saveConnectWording(fakeDb({}), { note: "x".repeat(201) }, null)).rejects.toThrow(/200/);
    expect(fillWording("Hi {first_name} at {company}", { name: "Jane Doe" })).toBe("Hi Jane at your organization");
    expect(fillWording("Book: {booking_link} or {my_booking_link}", { name: "Jane", my_name: "Andrew Polturak" })).toBe("Book: https://boreal.financial/book-pgi or https://boreal.financial/book-andrew"); // BI_SERVER_LI_BOOKING_LINK_v1
    expect(openUrlFor({ name: "Dan Lanchoney", company: "Drladvisory", email: "d@drladvisory.com" })).toMatch(/keywords=Dan%20Lanchoney$/);
    // LINKEDIN_SEARCH_SHORT_COMPANY_v1
    expect(openUrlFor({ name: "Samantha McDavid", company: "Kentucky Farmers Bank Corporation" })).toMatch(/keywords=Samantha%20McDavid%20Kentucky%20Farmers$/);
    expect(openUrlFor({ name: "Rob Evans", company: "The Business Development Corporation of South Carolina" })).toMatch(/keywords=Rob%20Evans%20Business%20Development$/);
  });
  it("lists lender companies without personal email domains", async () => {
    const list = await lenderCompanies(fakeDb({ companies: [{ name: "First Bank", domain: "firstbank.com" }, { name: "Joe Lending", domain: "gmail.com" }] }));
    expect(list).toEqual([{ name: "First Bank", domain: "firstbank.com" }, { name: "Joe Lending", domain: null }]);
  });
});
