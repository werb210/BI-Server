// BI_SERVER_LINKEDIN_SEQUENCES_v1 - LinkedFusion-style sequences, done by a person. The fake database answers by SQL.
import { describe, expect, it } from "vitest";
import { cleanSteps, markAccepted, markStep, perDay, session } from "../sequences";

const MON_10AM = new Date("2026-12-14T16:00:00Z"); // Monday 10:00 in Regina (UTC-6)
const SAT = new Date("2026-12-12T16:00:00Z");
const MON_5PM = new Date("2026-12-14T23:00:00Z");

function fakeDb(o: { seqs?: any[]; today?: number; week?: number; rows?: any[]; enrollment?: any }) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return { calls, query: async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("FROM bi_li_sequences WHERE status = 'active'")) return { rows: o.seqs ?? [] };
    if (sql.includes("FROM bi_li_actions WHERE outcome = 'sent'")) return { rows: [{ n: o.today ?? 0 }] };
    if (sql.includes("interval '7 days'")) return { rows: [{ n: o.week ?? 0 }] };
    if (sql.includes("FROM bi_li_enrollments e") && sql.includes("ORDER BY (e.step <= s.invite_step)")) return { rows: (o.rows ?? []).slice(0, Number(params[0])) };
    if (sql.includes("FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id WHERE e.id")) return { rows: o.enrollment ? [o.enrollment] : [] };
    if (sql.includes("SELECT id::text, contact_id::text, sequence_id::text, step FROM bi_li_enrollments")) return { rows: o.enrollment ? [o.enrollment] : [] };
    if (sql.includes("INSERT INTO bi_li_actions") || sql.includes("UPDATE bi_li_enrollments")) return { rows: [], rowCount: 1 };
    if (sql.includes("UPDATE bi_contacts SET linkedin_status")) return { rows: [{ id: params[0], linkedin_status: params[1], linkedin_url: params[3], first_name: "Jane", full_name: "Jane Doe", organization_name: "First Bank", email: null }] };
    if (sql.includes("bi_linkedin_connect_settings")) return { rows: [] };
    throw new Error("unexpected " + sql);
  } };
}
const SEQ = { id: "s1", name: "PGI lenders", daily_limit: 35, steps: [] };
const row = (i: number, step = 0) => ({ enrollment_id: `e${i}`, step, invite_step: 0, sequence_id: "s1", sequence: "PGI lenders", contact_id: `c${i}`, name: `Jane ${i}`, first_name: "Jane", title: null, email: null, linkedin_url: null, company: "First Bank", rank: 0,
  steps: [{ kind: "invite", after_days: 0, text: "Hi {{first_name}}, PGI for {{company}}." }, { kind: "message", after_days: 2, text: "Thanks for connecting, {{first_name}}." }] });

describe("LinkedIn sequences", () => {
  it("one invitation; view profile and follow before it, messages after it; the note within LinkedIn's limit", () => {
    const ok = cleanSteps([{ kind: "visit" }, { kind: "follow", after_days: 1 }, { kind: "invite", after_days: 1, text: "Hi {first_name}" }, { kind: "message", after_days: 3, text: "Thanks" }]);
    expect(ok.ok && ok.steps.map((s) => [s.kind, s.after_days])).toEqual([["visit", 0], ["follow", 1], ["invite", 1], ["message", 3]]);
    expect(ok.ok && ok.invite_step).toBe(2);
    expect(cleanSteps([{ kind: "invite", text: "x".repeat(201) }]).ok).toBe(false);
    expect(cleanSteps([{ kind: "invite", text: "Hi" }, { kind: "message", after_days: 2, text: "" }]).ok).toBe(false);
    expect(cleanSteps([{ kind: "message", text: "Hi" }]).ok).toBe(false); // no invitation
    expect(cleanSteps([{ kind: "message", text: "Hi" }, { kind: "invite", text: "x" }]).ok).toBe(false); // message before it
    expect(cleanSteps([{ kind: "invite", text: "x" }, { kind: "visit" }]).ok).toBe(false); // visit after it
    expect(cleanSteps([{ kind: "invite", text: "x" }, { kind: "invite", text: "y" }]).ok).toBe(false);
  });
  it("30-40 a day: never more than 40", () => {
    expect(perDay(35)).toBe(35);
    expect(perDay(500)).toBe(40);
    expect(perDay(undefined)).toBe(35);
  });
  it("is closed on weekends and after 4 pm", async () => {
    for (const t of [SAT, MON_5PM]) {
      const s = await session(fakeDb({ seqs: [SEQ], rows: [row(1)] }), { now: t });
      expect(s.open).toBe(false);
      expect(s.items).toHaveLength(0);
    }
  });
  it("gives who is due with the wording filled in, and stops at the day's limit", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(i));
    const s = await session(fakeDb({ seqs: [SEQ], rows, today: 30 }), { now: MON_10AM, take: 10 });
    expect(s.open).toBe(true);
    expect(s.items).toHaveLength(5); // 35 - 30 done today
    expect(s.items[0]).toMatchObject({ kind: "invite", text: "Hi Jane, PGI for First Bank." });
    expect((await session(fakeDb({ seqs: [SEQ], rows, today: 35 }), { now: MON_10AM })).items).toHaveLength(0);
  });
  it("leaves invitations out once LinkedIn's weekly limit is reached", async () => {
    const db = fakeDb({ seqs: [SEQ], rows: [row(1, 1)], week: 100 });
    await session(db, { now: MON_10AM });
    expect(db.calls.find((c) => c.sql.includes("ORDER BY (e.step <= s.invite_step)"))!.params[1]).toBe(false);
  });
  it("marking an invitation sent records it on the contact and moves on; replied ends the sequence", async () => {
    const db = fakeDb({ enrollment: { id: "e1", step: 0, status: "active", contact_id: "c1", sequence_id: "s1", n: 2, step_kind: "invite", invite_step: 0 } });
    expect(await markStep(db, "e1", "sent", "u1", null)).toMatchObject({ kind: "invite", outcome: "sent" });
    expect(db.calls.some((c) => c.sql.includes("UPDATE bi_contacts SET linkedin_status") && c.params[1] === "invited")).toBe(true);
    const db2 = fakeDb({ enrollment: { id: "e1", step: 1, status: "active", contact_id: "c1", sequence_id: "s1", n: 2, step_kind: "message", invite_step: 0 } });
    await markStep(db2, "e1", "replied", "u1", null);
    expect(db2.calls.some((c) => c.sql.includes("UPDATE bi_li_enrollments SET status") && c.params[1] === "replied")).toBe(true);
  });
  it("a view-profile step before the invitation just moves on (no invitation recorded)", async () => {
    const db = fakeDb({ enrollment: { id: "e1", step: 0, status: "active", contact_id: "c1", sequence_id: "s1", n: 3, step_kind: "visit", invite_step: 1 } });
    expect(await markStep(db, "e1", "sent", "u1", null)).toMatchObject({ kind: "visit", outcome: "sent" });
    expect(db.calls.some((c) => c.sql.includes("UPDATE bi_contacts SET linkedin_status"))).toBe(false);
  });
  it("only people are due, never a contact named after its firm", async () => {
    const db = fakeDb({ seqs: [SEQ], rows: [row(1)] });
    await session(db, { now: MON_10AM });
    expect(db.calls.find((c) => c.sql.includes("ORDER BY (e.step <= s.invite_step)"))!.sql).toContain("NOT IN (lower(btrim(coalesce(co.operating_name");
  });
  it("marking accepted connects the contact and starts the message clock", async () => {
    const db = fakeDb({ enrollment: { id: "e1", contact_id: "c1", sequence_id: "s1", step: 1 } });
    expect(await markAccepted(db, "e1", "u1")).toEqual({ ok: true });
    expect(db.calls.some((c) => c.sql.includes("UPDATE bi_contacts SET linkedin_status") && c.params[1] === "connected")).toBe(true);
    expect(db.calls.some((c) => c.sql.includes("'accept', 'accepted'"))).toBe(true);
  });
});
