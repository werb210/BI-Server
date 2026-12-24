// BI_SERVER_LI_ACCEPTANCES_v1
import { describe, expect, it } from "vitest";
import { upsertConnection } from "../crmSync";

function fakeDb(invitedEnrollment: string | null) {
  const calls: Array<[string, unknown[]]> = [];
  return { calls, query: async (sql: string, params: unknown[] = []) => {
    calls.push([sql, params]);
    if (sql.includes("linkedin_provider_id = $1::text")) return { rows: [{ id: "c-1" }] };
    if (sql.includes("a.kind = 'invite' AND a.outcome = 'sent'") && sql.includes("NOT EXISTS")) return { rows: invitedEnrollment ? [{ id: invitedEnrollment }] : [] };
    if (sql.includes("FROM bi_li_enrollments WHERE id = $1::uuid")) return { rows: [{ id: invitedEnrollment, contact_id: "c-1", sequence_id: "s-1", step: 1, node_id: "wait" }] };
    return { rows: [], rowCount: 1 };
  } };
}

describe("a connection someone we invited counts as accepted", () => {
  it("records the acceptance once for an invited contact", async () => {
    const db = fakeDb("e-1");
    await upsertConnection(db, "u-1", { id: "ACo1", first_name: "Jane", last_name: "Doe" });
    expect(db.calls.some(([s]) => s.includes("'accept', 'accepted'"))).toBe(true);
  });
  it("records nothing for a connection we never invited", async () => {
    const db = fakeDb(null);
    await upsertConnection(db, "u-1", { id: "ACo1", first_name: "Jane", last_name: "Doe" });
    expect(db.calls.some(([s]) => s.includes("'accept', 'accepted'"))).toBe(false);
  });
});
