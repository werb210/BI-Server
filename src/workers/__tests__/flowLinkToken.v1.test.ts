// BI_SERVER_QUICK_PARTNER_SIGNUP_v1
import { describe, expect, it } from "vitest";
import { withSignupToken } from "../flowWorker";
import { contactFromIntakeToken } from "../../services/pgiRegister/register";

const id = "6a05580c-0be7-41c9-8123-b691e8630313";
describe("flow page links carry the sign-up token", () => {
  it("adds ?t= to boreal.insure links, keeping the anchor", () => {
    const out = withSignupToken("https://www.boreal.insure/us-lenders#how", id);
    const u = new URL(out);
    expect(u.pathname).toBe("/us-lenders");
    expect(u.hash).toBe("#how");
    expect(contactFromIntakeToken(u.searchParams.get("t")!)).toBe(id);
  });
  it("leaves other sites and empty links alone", () => {
    expect(withSignupToken("https://www.boreal.financial/book-pgi", id)).toBe("https://www.boreal.financial/book-pgi");
    expect(withSignupToken("", id)).toBe("");
  });
});
