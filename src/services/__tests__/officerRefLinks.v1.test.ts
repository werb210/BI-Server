// BI_SERVER_OFFICER_REF_LINKS_v1
import { describe, expect, it, vi } from "vitest";
import { attributeOfficerRef, isOfficerCode, newOfficerCode, officerRefLink } from "../officerRefLinks";

describe("loan officer referral links", () => {
  it("makes codes the website accepts", () => {
    for (let i = 0; i < 50; i += 1) {
      const c = newOfficerCode();
      expect(c).toMatch(/^lo[a-z0-9]{8}$/);
      expect(/^[a-z0-9]{4,16}$/i.test(c)).toBe(true);
      expect(isOfficerCode(c)).toBe(true);
    }
    expect(isOfficerCode("abcd")).toBe(false);
  });
  it("reuses an officer's code and builds the link", async () => {
    const db = { query: vi.fn(async () => ({ rows: [{ ref_code: "loabcd2345" }] })) };
    expect(await officerRefLink(db as any, "44444444-4444-4444-8444-444444444444")).toEqual({ code: "loabcd2345", url: "https://www.boreal.insure/?ref=loabcd2345" });
    expect(db.query).toHaveBeenCalledTimes(1);
  });
  it("only tags applications with an officer code, never other referral codes", async () => {
    const db = { query: vi.fn(async () => ({ rows: [{ id: "a" }], rowCount: 1 })) };
    expect(await attributeOfficerRef(db as any, "a", "xyz123")).toBe(false);
    expect(db.query).not.toHaveBeenCalled();
    expect(await attributeOfficerRef(db as any, "a", "LOabcd2345")).toBe(true);
    expect((db.query.mock.calls[0] as any)[0]).toContain("a.lender_id IS NULL");
  });
});
