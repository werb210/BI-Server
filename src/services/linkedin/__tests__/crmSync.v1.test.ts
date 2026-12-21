// BI_SERVER_LI_CRM_SYNC_v1
import { describe, expect, it } from "vitest";
import { upsertConnection } from "../crmSync";

function fakeDb(found: { byId?: string; sameName?: string[] }) {
  const calls: Array<[string, unknown[]]> = [];
  return { calls, query: async (sql: string, params: unknown[] = []) => {
    calls.push([sql, params]);
    if (sql.includes("linkedin_provider_id = $1::text")) return { rows: found.byId ? [{ id: found.byId }] : [] };
    if (sql.includes("lower(btrim(full_name)) = lower($1)")) return { rows: (found.sameName ?? []).map((id) => ({ id })) };
    if (sql.startsWith("\n") || sql.includes("INSERT INTO bi_contacts")) return { rows: [{ id: "new-1" }] };
    return { rows: [], rowCount: 1 };
  } };
}

describe("LinkedIn connections join the CRM", () => {
  it("links an existing contact found by LinkedIn id", async () => {
    const db = fakeDb({ byId: "c-1" });
    expect(await upsertConnection(db, "u", { id: "ACo1", first_name: "Jane", last_name: "Doe", public_identifier: "jane-doe" })).toBe("c-1");
    expect(db.calls.some(([s]) => s.includes("INSERT INTO bi_li_connections"))).toBe(true);
  });
  it("uses a single same-name contact, otherwise adds a new one", async () => {
    expect(await upsertConnection(fakeDb({ sameName: ["c-2"] }), "u", { id: "ACo2", display_name: "Sam Lee" })).toBe("c-2");
    expect(await upsertConnection(fakeDb({ sameName: ["a", "b"] }), "u", { id: "ACo3", display_name: "Sam Lee" })).toBe("new-1");
  });
});
