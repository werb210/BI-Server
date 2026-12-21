// BI_SERVER_LENDER_PARTNER_LIST_v1
import { describe, expect, it, vi } from "vitest";
const q = vi.fn();
vi.mock("../../db", () => ({ pool: { query: (...a: unknown[]) => q(...a) } }));
import { addSignedUpLender } from "../biPgiRegisterRoutes";
import { cleanAnswers } from "../../services/pgiRegister/register";

const answers = cleanAnswers({ institution: { legal_name: "Vancity", website: "https://vancity.com", country: "CA" }, people: { signer: { name: "Pat Lee", email: "Pat@Vancity.com", phone: "+16045550000" } } });

describe("a finished sign-up puts the lender on the list", () => {
  it("brings back a row that was hidden", async () => {
    q.mockReset();
    q.mockImplementation(async (sql: string) => (sql.startsWith("SELECT id::text FROM bi_lenders") ? { rows: [{ id: "L1" }] } : { rows: [] }));
    expect(await addSignedUpLender(answers, null)).toBe("L1");
    const upd = q.mock.calls.find(([sql]) => String(sql).startsWith("UPDATE bi_lenders"));
    expect(String(upd?.[0])).toMatch(/on_partner_list = true/);
    expect(upd?.[1]).toContain("pat@vancity.com");
  });
  it("adds a new row when there is none", async () => {
    q.mockReset();
    q.mockImplementation(async (sql: string) => (sql.startsWith("INSERT INTO bi_lenders") ? { rows: [{ id: "L2" }] } : { rows: [] }));
    expect(await addSignedUpLender(answers, null)).toBe("L2");
  });
});
