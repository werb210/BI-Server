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
      if (f.market === "CA") { expect(f.link_url).toBe("https://www.pgicover.com"); expect(all).toContain("enter the code <strong>Boreal</strong>"); } // BI_SERVER_CANADA_CODE_v1
    });
  }
});

// BI_SERVER_US_LENDER_LINK_HOW_v1 - US bank and lender emails land on "How to become a partner".
describe("US lender link", () => {
  it("goes to /us-lenders#how", () => {
    expect(FLOW_PRESETS.find((f) => f.key === "lender_us")?.link_url).toBe("https://www.boreal.insure/us-lenders#how");
  });
});

// BI_SERVER_US_FLOW_COPY_v2 - US emails follow the signed agreement with PGI America Ltd.
import { FLOW_PRESETS as P2 } from "../flowPresets";
describe("US flow emails under the PGI America agreement", () => {
  for (const key of ["lender_us", "broker_us"]) {
    const preset = P2.find((x) => x.key === key)!;
    it(`${key}: every email says it is void where prohibited, names PGicover and Boreal's role`, () => {
      for (const e of Object.values(preset.emails)) {
        expect(e.body).toContain("This offer is void where prohibited.");
        expect(e.body).toContain("Applications, underwriting and policies are handled by PGicover.");
        expect(e.body).toContain("not a licensed insurance producer");
        expect(e.body).not.toMatch(/repays? the (loan|lender)|prevents default|pays the (whole )?loan off|guaranteed approval|commission|% of premium/i);
      }
      expect(preset.emails.e1.body).toContain("attached");
    });
  }
});
