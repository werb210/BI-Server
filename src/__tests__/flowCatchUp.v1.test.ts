// BI_SERVER_FLOW_CATCH_UP_v1
import { describe, expect, it, vi } from "vitest";
vi.mock("../services/sequenceSchedule", async (orig) => ({ ...(await orig<any>()), isSendableAt: () => true }));
import { sendCatchUp } from "../workers/flowWorker";

function db(rows: any[], suppressed = false) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const claimed = new Set<string>();
  return {
    calls,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes("FROM bi_flow_members m") && sql.includes("x1")) return { rows, rowCount: rows.length };
      if (sql.includes("INSERT INTO bi_flow_catch_up_sends")) { const id = String(params[0]); if (claimed.has(id)) return { rows: [], rowCount: 0 }; claimed.add(id); return { rows: [{ member_id: id }], rowCount: 1 }; }
      if (sql.includes("FROM bi_suppressions")) return { rows: suppressed ? [{}] : [], rowCount: suppressed ? 1 : 0 };
      return { rows: [], rowCount: 1 };
    },
  };
}
const row = { id: "m1", flow_id: "f1", contact_id: "c1", email: "pat@bank.com", round: 1, flow_name: "Lenders - United States",
  x1: { subject: "PGicover's lender summary", body: "<p>Hi {{first_name}}, attached.</p>", attachments: ["a1", "a2"], before: "2026-12-10T18:00:00Z" },
  from_name: "Andrew", reply_to: null, link_url: "https://www.boreal.insure", booking_url: "", first_name: "Pat", full_name: "Pat Lee", organization_name: "First Bank", contact_email: "pat@bank.com" };

describe("flow catch-up email", () => {
  it("sends once, with the attachments, to people who had the first email", async () => {
    const send = vi.fn(async () => undefined);
    const attachments = vi.fn(async (ids: unknown) => (ids as string[]).map((id) => ({ content: "JVBERg==", filename: `${id}.pdf`, type: "application/pdf", disposition: "attachment" as const })));
    const d = db([row]);
    const r = await sendCatchUp(d as any, { send, attachments } as any, new Date("2026-12-10T19:00:00Z"));
    expect(r.catch_up_sent).toBe(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "pat@bank.com", subject: "PGicover's lender summary", attachments: expect.arrayContaining([expect.objectContaining({ filename: "a1.pdf" })]) }));
    expect(d.calls.some((c) => c.sql.includes("UPDATE bi_flow_catch_up_sends") && c.params[1] === "sent")).toBe(true);
    expect(d.calls[0].sql).toMatch(/first_sent_at < COALESCE/);
  });

  it("skips unsubscribed or bounced people", async () => {
    const send = vi.fn(async () => undefined);
    const d = db([row], true);
    const r = await sendCatchUp(d as any, { send } as any, new Date());
    expect(r.catch_up_sent).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(d.calls.some((c) => c.sql.includes("UPDATE bi_flow_catch_up_sends") && c.params[1] === "unsubscribed_or_bounced")).toBe(true);
  });
});
