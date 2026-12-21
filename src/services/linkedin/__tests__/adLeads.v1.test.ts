// BI_SERVER_LINKEDIN_AD_LEADS_v1 - the fake database answers by SQL content.
import { describe, expect, it } from "vitest";
import { adLeadAudience, adLeadCountry, takeAdLead } from "../adLeads";

function fakeDb(existing: string | null = null) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return { calls, query: async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("SELECT id::text FROM bi_contacts WHERE lower(btrim(email))")) return { rows: existing ? [{ id: existing }] : [], rowCount: existing ? 1 : 0 };
    if (sql.includes("INSERT INTO bi_contacts")) return { rows: [{ id: "new-1" }], rowCount: 1 };
    if (sql.includes("UPDATE bi_contacts SET tags")) return { rows: [], rowCount: 1 };
    if (sql.includes("INSERT INTO bi_contact_activity")) return { rows: [], rowCount: 1 };
    throw new Error("unexpected " + sql.slice(0, 80));
  } };
}

describe("LinkedIn ad leads", () => {
  it("a new lender: tagged lender + linkedin_lead, US when the form has no country, answers noted", async () => {
    const db = fakeDb();
    const r = await takeAdLead(db, { first_name: "Jane", last_name: "Doe", email: " Jane@FirstBank.com ", company: "First Bank", title: "SBA Lending Officer", form_name: "PGI one-pager", answers: [{ question: "Loan types", answer: "SBA 7(a)" }] });
    expect(r).toEqual({ id: "new-1", created: true, audience: "lender" });
    const ins = db.calls.find((c) => c.sql.includes("INSERT INTO bi_contacts"))!;
    expect(ins.params).toEqual(["Jane Doe", "Jane", "Doe", "jane@firstbank.com", ["lender", "linkedin_lead"], "SBA Lending Officer", "First Bank", null, null, "United States"]);
    expect(String(db.calls.find((c) => c.sql.includes("bi_contact_activity"))!.params[1])).toContain("Loan types: SBA 7(a)");
  });
  it("an existing contact keeps their details and gains the tags", async () => {
    const db = fakeDb("c-9");
    const r = await takeAdLead(db, { full_name: "Sam Lee", email: "sam@x.com", title: "Commercial loan broker" });
    expect(r).toMatchObject({ id: "c-9", created: false, audience: "broker" });
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO bi_contacts"))).toBe(false);
  });
  it("no email: refused, nothing written", async () => {
    const db = fakeDb();
    expect(await takeAdLead(db, { full_name: "No Email" })).toHaveProperty("problem");
    expect(db.calls).toHaveLength(0);
  });
  it("country and audience", () => {
    expect(adLeadCountry("CA")).toBe("Canada");
    expect(adLeadCountry("U.S.")).toBe("United States");
    expect(adLeadAudience({ answers: [{ question: "I am a", answer: "Broker" }] })).toBe("broker");
    expect(adLeadAudience({ title: "VP Credit" })).toBe("lender");
  });
});
