import { describe, expect, it } from "vitest";
import { referralTags } from "../flowWorker";

describe("BI_SERVER_REFERRAL_TAGS_v1", () => {
  it("drops email_pattern and adds the referral tag", () => {
    expect(referralTags(["lender", "email_pattern", "us lender"]).sort()).toEqual(["lender", "referred by auto-reply", "us lender"]);
  });
  it("copes with no tags", () => {
    expect(referralTags(null)).toEqual(["referred by auto-reply"]);
  });
});
