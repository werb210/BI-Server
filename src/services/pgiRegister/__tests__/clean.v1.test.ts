import { describe, expect, it } from "vitest";
import { cleanPersonText, cleanPlace, cleanRows, reasonGroup } from "../clean";
import { reasonCounts } from "../weekly";

describe("BI_SERVER_REGISTER_CLEAN_v1", () => {
  it("drops job titles and postal codes from a location", () => {
    expect(cleanPlace("Senior Vice President")).toBeNull();
    expect(cleanPlace("Commercial Loan Officer")).toBeNull();
    expect(cleanPlace("MN 55402 (HQ")).toBe("MN");
    expect(cleanPlace("Lehi")).toBe("Lehi");
  });
  it("removes LinkedIn badge text from a contact", () => {
    expect(cleanPersonText("Jane Doe 2nd degree connection")).toBe("Jane Doe");
    expect(cleanPersonText("VP Lending · LinkedIn premium member")).toBe("VP Lending");
    expect(cleanPersonText("2nd degree connection")).toBeNull();
  });
  it("leaves out non-firms and registered-agent contacts", () => {
    const rows = cleanRows([
      { company: "Independent Consultant", city: null, region: null, country: "US", people: [] },
      { company: "RCAP Leasing", city: "Dallas", region: "TX", country: "US", people: [{ name: "Csc", title: "Registered Agent" }] },
      { company: "Alerus", city: "Commercial Banking Officer", region: "ND", country: "US", people: [{ name: "Ann Lee 1st degree connection", title: null }] },
    ]);
    expect(rows.map((r) => r.company)).toEqual(["RCAP Leasing", "Alerus"]);
    expect(rows[0].people).toEqual([]);
    expect(rows[1].city).toBeNull();
    expect(rows[1].people[0].name).toBe("Ann Lee");
  });
  it("counts every 'moved here from' reason as one line", () => {
    expect(reasonGroup("Jo Smith moved here from Wells Fargo")).toBe("moved here from another lender (LinkedIn)");
    const counts = reasonCounts([
      { registered_reason: "A moved here from X" }, { registered_reason: "B moved here from Y" }, { registered_reason: "replied" },
    ]);
    expect(counts).toEqual([["moved here from another lender (LinkedIn)", 2], ["replied", 1]]);
  });
});
