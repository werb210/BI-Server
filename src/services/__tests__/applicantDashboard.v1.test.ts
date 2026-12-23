import { describe, it, expect } from "vitest";
import { documentList, isYoungBusiness } from "../applicantDashboard";
import { runStageNoticeTick, noticeEmail } from "../../workers/applicantStageNotices";

describe("applicant dashboard (US PGI app)", () => {
  it("lists the five PGI documents, with the reason for any sent back", () => {
    const items = documentList([
      { doc_type: "profit_loss", original_filename: "old.pdf", created_at: "2026-12-01", review_status: "rejected", rejection_reason: "Missing months" },
      { doc_type: "balance_sheet", original_filename: "bs.pdf", created_at: "2026-12-02", review_status: "accepted", rejection_reason: null },
    ], false);
    expect(items.map((d) => d.type)).toEqual(["loan_agreement", "profit_loss", "balance_sheet", "ar_aging", "ap_aging"]);
    expect(items[1]).toMatchObject({ status: "sent_back", reason: "Missing months" });
    expect(items[2].status).toBe("accepted");
    expect(items.every((d) => d.why.length > 10)).toBe(true);
  });
  it("adds the résumé and forecast for a business under 3 years old", () => {
    expect(documentList([], true).map((d) => d.type)).toContain("financial_forecast");
    expect(isYoungBusiness("2025-06", new Date("2026-12-23"))).toBe(true);
    expect(isYoungBusiness("2019-01-01", new Date("2026-12-23"))).toBe(false);
    expect(isYoungBusiness("", new Date("2026-12-23"))).toBe(false);
  });
});

describe("stage notices", () => {
  it("records a file the first time and tells the applicant on the next change", async () => {
    let key: string | null = null;
    let status = "document_review";
    const db = { query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM bi_applications")) return { rows: [{ id: "a1", public_id: "P1", stage: "documents_pending", status, updated_at: null, last_key: key, email: "x@example.com", name: "Pat Lee", business: "Acme" }] };
      if (sql.startsWith("UPDATE bi_applications")) { key = String(params?.[1]); return { rows: [] }; }
      return { rows: [] };
    } };
    const sent: string[] = [];
    const deps = { push: async (_a: string, t: string) => { sent.push(`push ${t}`); }, email: async (to: string, s: string) => { sent.push(`email ${to} ${s}`); } };
    expect(await runStageNoticeTick(db, deps)).toEqual({ recorded: 1, notified: 0 });
    expect(sent).toEqual([]);
    status = "under_review";
    expect(await runStageNoticeTick(db, deps)).toEqual({ recorded: 0, notified: 1 });
    expect(sent[0]).toBe("push The insurer is reviewing your application");
    expect(sent[1]).toContain("email x@example.com");
    expect(await runStageNoticeTick(db, deps)).toEqual({ recorded: 0, notified: 0 });
  });
  it("writes a short plain email", () => {
    const m = noticeEmail("Pat Lee", "Acme <LLC>", "Your quote is ready", "Our team will walk you through it.");
    expect(m.text.startsWith("Hi Pat,")).toBe(true);
    expect(m.html).toContain("Acme &lt;LLC&gt;");
  });
});
