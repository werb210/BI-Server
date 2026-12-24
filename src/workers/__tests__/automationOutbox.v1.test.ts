// BI_SERVER_AUTOMATION_EVENTS_v1
import { describe, expect, it, vi } from "vitest";
import { runOutboxTick, queueRenewals } from "../automationOutbox";
import { runAutomationAction, ActionError } from "../../services/automationActions";

const APP = "11111111-1111-4111-8111-111111111111";
const CONTACT = "22222222-2222-4222-8222-222222222222";

function fakeDb(answers: Array<[string, any]>) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    for (const [needle, ans] of answers) if (sql.includes(needle)) return typeof ans === "function" ? ans(params) : ans;
    return { rows: [], rowCount: 0 };
  });
  return { db: { query }, calls };
}

describe("outbox sender", () => {
  it("describes each event with the record's facts and marks the batch sent", async () => {
    const { db, calls } = fakeDb([
      ["FROM bi_automation_outbox WHERE sent_at IS NULL", { rows: [
        { id: 1, trigger: "bi.application.stage_changed", subject_type: "application", subject_id: APP, from_stage: "created", to_stage: "document_review", extra: {} },
        { id: 2, trigger: "bi.contact.replied", subject_type: "contact", subject_id: CONTACT, from_stage: null, to_stage: null, extra: { channel: "email" } },
      ] }],
      ["FROM bi_applications a LEFT JOIN bi_contacts", { rows: [{ id: APP, first_name: "Sam", full_name: "Sam Lee", email: "sam@x.com", loan_amount: "250000", business_name: "Acme", owner_id: null }] }],
      ["FROM bi_contacts c LEFT JOIN bi_companies", { rows: [{ id: CONTACT, first_name: "Jo", full_name: "Jo Banker", email: "jo@bank.com", contact_type: "lender" }] }],
    ]);
    const post = vi.fn(async () => ({ ok: true, status: 200, body: { ok: true, accepted: 2, rejected: [] } }));
    expect(await runOutboxTick(db as any, post)).toEqual({ sent: 2, failed: 0 });
    const events = (post.mock.calls[0] as any)[0];
    expect(events[0]).toMatchObject({ trigger: "bi.application.stage_changed", subject: { type: "application", id: APP }, to_stage: "document_review", data: { first_name: "Sam", loan_amount: 250000, business_name: "Acme" } });
    expect(events[1].data).toMatchObject({ channel: "email", contact_type: "lender" });
    expect(calls.some((c) => c.sql.includes("SET sent_at = now()"))).toBe(true);
  });

  it("keeps the events for a retry when BF-Server is down", async () => {
    const { db, calls } = fakeDb([["FROM bi_automation_outbox WHERE sent_at IS NULL", { rows: [{ id: 5, trigger: "bi.quote.ready", subject_type: "application", subject_id: APP, extra: {} }] }]]);
    const post = vi.fn(async () => ({ ok: false, status: 503, body: { error: "down" } }));
    expect(await runOutboxTick(db as any, post)).toEqual({ sent: 0, failed: 1 });
    expect(calls.some((c) => c.sql.includes("attempts = attempts + 1, last_error"))).toBe(true);
    expect(calls.some((c) => c.sql.includes("SET sent_at"))).toBe(false);
  });

  it("queues renewals once per policy and expiry date", async () => {
    const { db, calls } = fakeDb([["'bi.policy.renewal_due'", { rows: [], rowCount: 3 }]]);
    expect(await queueRenewals(db as any)).toBe(3);
    expect(calls[0]!.sql).toContain("ON CONFLICT (dedupe_key)");
  });
});

describe("workflow actions", () => {
  const deps = { email: vi.fn(async () => ({})), sms: vi.fn(async () => ({ ok: true })) };

  it("moves an application to a portal stage and keeps the Kanban stage in step", async () => {
    const { db, calls } = fakeDb([["UPDATE bi_applications SET status", { rows: [], rowCount: 1 }]]);
    expect(await runAutomationAction(db as any, deps, "bi_set_stage", { type: "application", id: APP }, { stage: "document_review" })).toBe("stage document_review");
    expect(calls[0]!.params).toEqual([APP, "document_review", "documents_pending"]);
    expect(calls.some((c) => c.sql.includes("INSERT INTO bi_activity"))).toBe(true);
    await expect(runAutomationAction(db as any, deps, "bi_set_stage", { type: "application", id: APP }, { stage: "bogus" })).rejects.toBeInstanceOf(ActionError);
  });

  it("never emails someone who unsubscribed, and emails a lender as marketing", async () => {
    const blocked = fakeDb([["FROM bi_contacts WHERE id", { rows: [{ email: "jo@bank.com" }] }], ["FROM bi_suppressions", { rows: [{ "?column?": 1 }] }]]);
    expect(await runAutomationAction(blocked.db as any, deps, "bi_send_email", { type: "contact", id: CONTACT }, { subject: "Hi", body: "B" })).toBe("skip: unsubscribed");
    expect(deps.email).not.toHaveBeenCalled();
    const ok = fakeDb([["FROM bi_contacts WHERE id", { rows: [{ email: "jo@bank.com" }] }]]);
    await runAutomationAction(ok.db as any, deps, "bi_send_email", { type: "contact", id: CONTACT }, { subject: "Hi", body: "Line 1\nLine 2" });
    expect(deps.email).toHaveBeenCalledWith(expect.objectContaining({ to: "jo@bank.com", transactional: false, html: "Line 1<br>Line 2" }));
  });

  it("does not text someone who opted out", async () => {
    const { db } = fakeDb([["FROM bi_applications a LEFT JOIN", { rows: [{ email: null, phone: "+15555550100" }] }], ["FROM bi_sms_opt_outs", { rows: [{ "?column?": 1 }] }]]);
    expect(await runAutomationAction(db as any, deps, "bi_send_sms", { type: "application", id: APP }, { body: "Hi" })).toBe("skip: opted out of texts");
    expect(deps.sms).not.toHaveBeenCalled();
  });

  it("stops both kinds of sequence for the application's contact", async () => {
    const { db } = fakeDb([
      ["SELECT primary_contact_id", { rows: [{ id: CONTACT }] }],
      ["UPDATE bi_sequence_enrollments", { rows: [], rowCount: 1 }],
      ["UPDATE bi_li_enrollments", { rows: [], rowCount: 1 }],
    ]);
    expect(await runAutomationAction(db as any, deps, "bi_stop_sequences", { type: "application", id: APP }, {})).toBe("stopped 2 sequence(s)");
  });

  it("refuses a bad subject", async () => {
    const { db } = fakeDb([]);
    await expect(runAutomationAction(db as any, deps, "bi_add_note", { type: "application", id: "nope" } as any, { body: "x" })).rejects.toThrow("bad_subject");
  });
});
