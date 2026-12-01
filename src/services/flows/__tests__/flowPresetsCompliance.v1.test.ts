// BI_SERVER_PGI_COMPLIANCE_v1 - PGI Canada Ltd.'s notice of 2026-11-19: the starting flow emails carry only what PGI
// authorized and name the licensed broker.
import { describe, expect, it } from "vitest";
import { FLOW_PRESETS } from "../flowPresets";

const BANNED = [
  /2\.6%|2\.7%|about 2%|~2%/, /EBITDA|12\+ months/, /pays (the|toward the) (bank|lender|guarantee)/i, /stronger guarantee|better.quality/i,
  /referral fee|commission|you earn/i, /Markel/, /home is no longer|savings/i, /approve files|close more|win more/i,
  /80%|90%|70%|\$1,000,000|\$5,000,000/, /negotiating leverage/i, /Boreal Insurance/,
];

describe("flow presets", () => {
  for (const f of FLOW_PRESETS) {
    it(`${f.name} carries only authorized statements`, () => {
      const all = Object.values(f.emails).map((e) => `${e.subject} ${e.body}`).join(" ");
      for (const re of BANNED) expect(all, `${f.name} matches ${re}`).not.toMatch(re);
      expect(all).toMatch(f.market === "CA" ? /PGI Canada Ltd\./ : /PGI America Ltd\./);
      if (f.market === "US") expect(all).not.toMatch(/1\.8%/);
      if (f.market === "CA") expect(f.link_url).toBe("https://www.boreal.insure"); // BI_SERVER_OWN_APPLICATION_v1
    });
  }
});

// BI_SERVER_US_LENDER_LINK_HOW_v1 - US bank and lender emails land on "How to become a partner".
describe("US lender link", () => {
  it("goes to /us-lenders#how", () => {
    expect(FLOW_PRESETS.find((f) => f.key === "lender_us")?.link_url).toBe("https://www.boreal.insure/us-lenders#how");
  });
});

describe("BI_SERVER_LENDER_BROKER_QUESTION_v1", () => {
  it("asks lenders (not brokers) whether they take broker deals in both follow-ups", async () => {
    const { presetByKey } = await import("../flowPresets");
    for (const k of ["lender_us", "lender_ca"]) {
      const e = presetByKey(k)!.emails;
      expect(e.o1.body).toContain("commercial loan brokers");
      expect(e.n2.body).toContain("commercial loan brokers");
      expect(e.e1.body).not.toContain("commercial loan brokers");
    }
    expect(presetByKey("broker_us")!.emails.o1.body).not.toContain("commercial loan brokers");
  });
});
