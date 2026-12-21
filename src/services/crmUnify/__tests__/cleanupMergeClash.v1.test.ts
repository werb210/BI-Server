// BI_SERVER_CLEANUP_MERGE_CLASH_v1
import { describe, expect, it, vi } from "vitest";

const merge = vi.fn(async () => ({}));
vi.mock("../companyMerge", () => ({ mergeCompanies: (...a: unknown[]) => merge(...(a as [])) }));
vi.mock("../../../platform/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { applyCleanup, scanCleanup } from "../cleanup";

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";

describe("clean-up name clash", () => {
  it("labels a cleaned name another company already has", async () => {
    const db = { query: vi.fn(async (sql: string) => {
      if (sql.includes("bi_crm_cleanup_ignores")) return { rows: [] };
      if (sql.includes("FROM bi_companies")) return { rows: [
        { id: A, legal_name: "Frost  Bank" }, { id: B, legal_name: "Frost Bank" },
      ] };
      return { rows: [] };
    }) };
    const out = await scanCleanup(db as any, "company");
    const row = out.find((c) => c.entityId === A && c.field === "legal_name");
    expect(row?.after).toBe("Frost Bank");
    expect(row?.reason).toMatch(/Fix merges the two/);
  });

  it("merges into the existing company instead of skipping", async () => {
    const client = { query: vi.fn(async (sql: string) => {
      if (sql.includes("INSERT INTO bi_crm_cleanup_batches")) return { rows: [{ id: "b" }] };
      if (sql.startsWith("UPDATE bi_companies SET \"legal_name\"")) throw Object.assign(new Error("dup"), { code: "23505" });
      if (sql.includes("lower(btrim(legal_name))")) return { rows: [{ id: B }] };
      return { rows: [], rowCount: 0 };
    }) };
    const r = await applyCleanup(client as any, [{ entity: "company", entityId: A, record: "Frost  Bank", field: "legal_name", before: "Frost  Bank", after: "Frost Bank", reason: "Extra spaces" }], "u1");
    expect(merge).toHaveBeenCalledWith(client, { survivorId: B, loserIds: [A], userId: "u1" });
    expect(r.merged).toBe(1);
    expect(r.skipped).toHaveLength(0);
  });
});
