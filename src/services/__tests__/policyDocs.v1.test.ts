// BI_SERVER_POLICY_DOCS_v1
import { describe, expect, it, vi } from "vitest";
import { applicantDashboard } from "../applicantDashboard";

describe("policy documents in the app", () => {
  it("lists the policy papers once the policy is issued", async () => {
    const db = { query: vi.fn(async (sql: string) => {
      if (sql.includes("FROM bi_applications") && sql.includes("ORDER BY")) return { rows: [{ id: "a1", public_id: "P1", business_name: "Acme", created_at: "2026-12-01" }] };
      if (sql.includes("FROM bi_applications a WHERE a.id")) return { rows: [{ id: "a1", public_id: "P1", status: "policy_issued", stage: "bound", policy_id: "POL-9", policy_bound_at: "2026-12-20" }] };
      if (sql.includes("doc_slot = 'policy'")) return { rows: [{ id: "d1", original_filename: "Policy.pdf", created_at: "2026-12-21" }] };
      return { rows: [] };
    }) };
    const d: any = await applicantDashboard(db as any, "+15555550100");
    expect(d.policy).toMatchObject({ policyNumber: "POL-9", documents: [{ id: "d1", filename: "Policy.pdf" }] });
  });
});
