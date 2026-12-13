// BI_SERVER_LINKEDIN_CAPTURE_v1
import { describe, expect, it } from "vitest";
import { saveCapture, saveCaptureList, splitLocation, titleFromHeadline } from "../capture";

function fakeDb(state: { contacts: any[]; companies: any[] }) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes("FROM bi_contacts WHERE lower(rtrim(linkedin_url")) return { rows: state.contacts.filter((c) => c.linkedin_url === params[0]) };
      if (sql.includes("FROM bi_contacts WHERE lower(btrim(full_name))")) return { rows: state.contacts.filter((c) => c.full_name.toLowerCase() === String(params[0]).toLowerCase()) };
      if (sql.includes("FROM bi_companies")) return { rows: state.companies.filter((c) => c.legal_name.toLowerCase() === String(params[0]).toLowerCase()) };
      if (sql.includes("INSERT INTO bi_companies")) return { rows: [{ id: "co-new" }] };
      if (sql.includes("INSERT INTO bi_contacts")) return { rows: [{ id: "c-new" }] };
      if (sql.includes("INSERT INTO bi_pgi_register")) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  };
}

describe("Save to Boreal CRM from LinkedIn", () => {
  it("reads location and title", () => {
    expect(splitLocation("Ashland, Kentucky, United States")).toEqual({ city: "Ashland", state: "Kentucky", country: "United States" });
    expect(titleFromHeadline("SBA Lending Officer | AVP | Helping Alaska Businesses")).toBe("SBA Lending Officer");
  });

  it("moves a contact to their new company, adds the company, notes it and registers it", async () => {
    const db = fakeDb({ contacts: [{ id: "c1", full_name: "Samantha McDavid", company_id: "co-old", organization_name: "Kentucky Farmers Bank Corporation", tags: ["lender"], outreach_segment: "lender" }], companies: [] });
    const r = await saveCapture(db as any, { url: "https://www.linkedin.com/in/samanthamcdavidaapncp/", name: "Samantha McDavid, CUCO", headline: "Members Choice Credit Union", company: "Members Choice Credit Union", title: "Policy and Procedures Coordinator", location: "Ashland, Kentucky, United States" }, { id: "u1", name: "Todd" });
    expect(r.name).toBe("Samantha McDavid");
    expect(r.company_added).toBe(true);
    expect(r.moved).toEqual({ from: "Kentucky Farmers Bank Corporation", to: "Members Choice Credit Union" });
    expect(r.registered).toBe(true);
    expect(r.summary).toMatch(/Moved from Kentucky Farmers Bank Corporation to Members Choice Credit Union/);
    const upd = db.calls.find((c) => c.sql.includes("UPDATE bi_contacts"))!;
    expect(upd.params).toContain("co-new");
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO bi_contact_activity"))).toBe(true);
  });

  it("adds someone new with their company", async () => {
    const db = fakeDb({ contacts: [], companies: [{ id: "co1", legal_name: "First National Bank Alaska" }] });
    const r = await saveCapture(db as any, { url: "linkedin.com/in/dnicholson", name: "Daniel Nicholson", headline: "SBA Lending Officer | AVP", company: "First National Bank Alaska" }, { id: null, name: null });
    expect(r.contact_added).toBe(true);
    expect(r.company_added).toBe(false);
    expect(r.company_id).toBe("co1");
    expect(r.title).toBe("SBA Lending Officer");
    expect(r.registered).toBe(false); // new contacts register through engagement, as before
  });

  it("refuses a page that is not a profile", async () => {
    await expect(saveCapture(fakeDb({ contacts: [], companies: [] }) as any, { url: "https://www.linkedin.com/feed/", name: "x" }, { id: null, name: null })).rejects.toThrow(/LinkedIn profile/);
  });

  // BI_SERVER_SALESNAV_CAPTURE_v1
  it("saves the people on a Sales Navigator results page without a profile link, and skips anyone unreadable", async () => {
    const db = fakeDb({ contacts: [], companies: [] });
    const r = await saveCaptureList(db as any, [
      { sales_url: "https://www.linkedin.com/sales/lead/ACwAAA,NAME_SEARCH,abc?_ntb=x", name: "Sarika Sikand", title: "VP, SBA Business Development", company: "SBA Lafayette", location: "Woodbridge, New Jersey, United States" },
      { sales_url: "https://www.linkedin.com/sales/lead/ACwBBB", name: "", company: "Nobody Bank" },
      { url: "https://example.com/x", name: "No Link" },
    ], { id: "u1", name: "Todd" });
    expect(r).toMatchObject({ saved: 1, added: 1, companies_added: 1, skipped: 2, contact_ids: ["c-new"] });
    const ins = db.calls.find((c) => c.sql.includes("INSERT INTO bi_contacts"))!;
    expect(ins.params[6]).toBeNull(); // no linkedin.com/in/ link
    expect(ins.params[0]).toBe("Sarika Sikand");
    expect(db.calls.some((c) => c.sql.includes("FROM bi_contacts WHERE lower(rtrim(linkedin_url"))).toBe(false);
  });
});
