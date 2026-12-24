// BI_SERVER_LINKEDIN_SEQUENCES_v1 / BI_SERVER_LI_IF_THEN_v1 - if/then LinkedIn sequences worked by a team. The fake
// database answers by SQL content.
import { describe, expect, it } from "vitest";
import { advance, cleanGraph, defaultGraph, graphFromSteps, nodeForStep, replyTarget, type Graph } from "../sequenceGraph";
import { INVITES_PER_DAY, MAX_PER_DAY, TITLE_FIT_SQL, enroll, titleFits, cleanSteps, markAccepted, markReplied, markStep, perDay, searchKey, session } from "../sequences";

const MON_10AM = new Date("2026-12-14T16:00:00Z"); // Monday 10:00 in Regina (UTC-6)
const SAT = new Date("2026-12-12T16:00:00Z");
const MON_5PM = new Date("2026-12-14T23:00:00Z");
const H = 3_600_000, D = 24 * H;
const TODD = { id: "u-todd", name: "Todd W" }, ANDREW = { id: "u-andrew", name: "Andrew P" };

// Todd's example: invite -> if accepted (4 days) -> Yes: wait 2 hours, message 2 / No: message 3 (InMail) -> end.
const TODDS: Graph = { start: "inv", nodes: {
  inv: { kind: "invite", text: "Hi {first_name}", next: "acc" },
  acc: { kind: "if_accepted", timeout_days: 4, yes: "w", no: "m3" },
  w: { kind: "wait", value: 2, unit: "hours", next: "m2" },
  m2: { kind: "message", text: "Thanks {first_name}", next: "end" },
  m3: { kind: "inmail", subject: "PGI", text: "Hi {first_name}", next: "end" },
  end: { kind: "end" },
} };
const facts = (o: Partial<Parameters<typeof advance>[2]> = {}) => ({ now: 0, nodeAt: 0, connected: false, connectedAt: null, replied: false, repliedAt: null, hasEmail: false, ...o });

describe("the if/then graph", () => {
  it("accepts Todd's example and the ready-made one", () => {
    expect(cleanGraph(TODDS).ok).toBe(true);
    expect(cleanGraph(defaultGraph()).ok).toBe(true);
  });
  it("keeps LinkedIn's rules: messages only after Yes, one invitation, the note within 200, no loops", () => {
    const bad = (nodes: any, start = Object.keys(nodes)[0]) => cleanGraph({ start, nodes });
    expect(bad({ m: { kind: "message", text: "hi", next: null } }).ok).toBe(false); // message to a stranger
    expect(bad({ i: { kind: "invite", text: "x", next: "a" }, a: { kind: "if_accepted", yes: null, no: "m" }, m: { kind: "message", text: "hi" } }).ok).toBe(false); // message on the No path
    expect(bad({ i: { kind: "invite", text: "x".repeat(201) } }).ok).toBe(false);
    expect(bad({ i: { kind: "invite", text: "x", next: "j" }, j: { kind: "invite", text: "y" } }).ok).toBe(false);
    expect(bad({ a: { kind: "wait", value: 1, next: "b" }, b: { kind: "visit", next: "a" } }).ok).toBe(false); // loop
    expect(bad({ a: { kind: "if_accepted", yes: null, no: null } }).ok).toBe(false); // check with no invitation before it
    expect(bad({ i: { kind: "invite", text: "x", next: "e" }, e: { kind: "email", text: "", next: null } }).ok).toBe(false); // email needs wording
    expect(bad({ i: { kind: "inmail", text: "Hi", next: null } }).ok).toBe(true); // InMail can go to anyone
  });
  it("accepted -> waits 2 hours from the acceptance, then message 2", () => {
    expect(advance(TODDS, "acc", facts({ now: 1 * D, connected: false }))).toEqual({ node: "acc", at: 0, done: false }); // still waiting
    const r = advance(TODDS, "acc", facts({ now: 1 * D, connected: true, connectedAt: 1 * D }));
    expect(r).toEqual({ node: "w", at: 1 * D, done: false });
    expect(advance(TODDS, "w", facts({ now: 1 * D + 2 * H, nodeAt: 1 * D })).node).toBe("m2");
  });
  it("not accepted after 4 days -> message 3", () => {
    expect(advance(TODDS, "acc", facts({ now: 4 * D }))).toEqual({ node: "m3", at: 4 * D, done: false });
  });
  it("if has email, end", () => {
    const g = defaultGraph();
    expect(advance(g, "hasEmail", facts({ hasEmail: true })).node).toBe("email");
    expect(advance(g, "hasEmail", facts({ hasEmail: false })).node).toBe("task");
    expect(advance(g, "end", facts()).done).toBe(true);
  });
  it("a reply goes to the nearest 'If they replied' ahead (or none)", () => {
    expect(replyTarget(defaultGraph(), "m2")).toBe("rep");
    expect(replyTarget(TODDS, "m2")).toBeNull();
  });
  it("older straight-line sequences become a graph and keep their place", () => {
    const steps = [{ kind: "invite", after_days: 0, text: "Hi" }, { kind: "message", after_days: 2, text: "Thanks" }];
    const g = graphFromSteps(steps, 0);
    expect(cleanGraph(g).ok).toBe(true);
    expect(g.start).toBe("s0");
    expect(nodeForStep(steps, 0, 1)).toBe("acc");
    expect(advance(g, "acc", facts({ now: 1 * D, connected: true, connectedAt: 0 })).node).toBe("w1");
    expect(cleanSteps(steps).ok).toBe(true);
    expect(cleanSteps([{ kind: "message", text: "Hi" }]).ok).toBe(false);
  });
});

function fakeDb(o: { perSeq?: any[]; enrollSeq?: any; staff?: any; seqs?: any[]; counts?: { today?: number; invites_today?: number; invites_week?: number }; rows?: any[]; facts?: any[]; enrollment?: any; claimedBy?: Record<string, string> }) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return { calls, query: async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("FROM bi_li_staff WHERE user_id")) return { rows: o.staff ? [o.staff] : [] };
    if (sql.includes("WHERE kind = 'invite' AND outcome = 'sent' AND done_by IS NOT DISTINCT FROM $1 AND done_at >= (date_trunc('day', now() AT TIME ZONE 'America/Regina') AT TIME ZONE 'America/Regina') GROUP BY sequence_id")) return { rows: o.perSeq ?? [] };
    if (sql.includes("SELECT graph, steps, invite_step, connected_only FROM bi_li_sequences")) return { rows: o.enrollSeq ? [o.enrollSeq] : [] };
    if (sql.includes("INSERT INTO bi_li_enrollments")) return { rows: [], rowCount: 7 };
    if (sql.includes("FROM bi_li_sequences WHERE status = 'active'")) return { rows: o.seqs ?? [] };
    if (sql.includes("FROM bi_li_actions WHERE outcome = 'sent' AND done_by")) return { rows: [{ today: 0, invites_today: 0, invites_week: 0, ...o.counts }] };
    if (sql.includes("c.linkedin_status_at, coalesce(btrim(c.email)")) return { rows: o.facts ?? [] };
    if (sql.includes("WHERE q.seq_pos <= 300")) return { rows: o.rows ?? [] };
    if (sql.includes("SET assigned_to = $2, assigned_name = $3 WHERE id = $1::uuid AND assigned_to IS NULL")) {
      const taken = o.claimedBy?.[String(params[0])]; return { rows: [], rowCount: taken ? 0 : 1 };
    }
    if (sql.includes("FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id WHERE e.id")) return { rows: o.enrollment ? [o.enrollment] : [] };
    if (sql.includes("SELECT id::text, contact_id::text, sequence_id::text, step, node_id FROM bi_li_enrollments")) return { rows: o.enrollment ? [o.enrollment] : [] };
    if (sql.includes("INSERT INTO bi_li_actions") || sql.includes("UPDATE bi_li_enrollments")) return { rows: [], rowCount: 1 };
    if (sql.includes("UPDATE bi_contacts SET linkedin_status")) return { rows: [{ id: params[0], linkedin_status: params[1], linkedin_url: params[3], first_name: "Jane", full_name: "Jane Doe", organization_name: "First Bank", email: null }] };
    if (sql.includes("bi_linkedin_connect_settings")) return { rows: [] };
    throw new Error("unexpected " + sql.slice(0, 120));
  } };
}
const SEQ = { id: "s1", name: "PGI lenders", graph: TODDS, team: [TODD, ANDREW], created_by: TODD.id };
const row = (i: number, node = "inv", assigned: string | null = null) => ({ enrollment_id: `e${i}`, node_id: node, assigned_to: assigned, sequence_id: "s1", sequence: "PGI lenders",
  contact_id: `c${i}`, name: `Jane ${i}`, first_name: "Jane", title: null, email: null, linkedin_url: null, linkedin_sales_url: null, linkedin_status: null, company: "First Bank", rank: 0 });

describe("the session", () => {
  it("40 actions a day, 20 invitations a day each", () => {
    expect(MAX_PER_DAY).toBe(100); // BI_SERVER_LI_HIGHER_LIMITS_v1 - most a person can be set to
    expect(INVITES_PER_DAY).toBe(20);
    expect(perDay(500)).toBe(100);
  });
  it("is closed on weekends and after 4 pm", async () => {
    for (const t of [SAT, MON_5PM]) {
      const s = await session(fakeDb({ seqs: [SEQ], rows: [row(1)] }), { now: t, me: TODD });
      expect(s.open).toBe(false);
      expect(s.items).toHaveLength(0);
    }
  });
  it("gives each step with its link and wording; messages first; invitations stop at 20 a day", async () => {
    const rows = [...Array.from({ length: 8 }, (_, i) => row(i)), row(50, "m2", TODD.id), row(51, "m3", TODD.id)];
    const s = await session(fakeDb({ seqs: [SEQ], rows, counts: { invites_today: 17 } }), { now: MON_10AM, me: TODD, take: 10 });
    expect(s.items.map((x: any) => x.kind)).toEqual(["message", "inmail", "invite", "invite", "invite"]);
    expect(s.items[0]).toMatchObject({ text: "Thanks Jane", open_url: expect.stringContaining("linkedin.com/search/results/people") });
    expect(s.items[1].open_url).toContain("linkedin.com/sales/search/people?keywords=");
    expect(s.items[2]).toMatchObject({ text: "Hi Jane" });
  });
  it("my own limit: Andrew at 10 invitations a day, and my name signs the wording", async () => {
    const rows = Array.from({ length: 15 }, (_, i) => row(i));
    const s = await session(fakeDb({ seqs: [SEQ], rows, staff: { name: "Andrew Polturak", invites_per_day: 10, actions_per_day: 40 }, counts: { invites_today: 8 } }), { now: MON_10AM, me: ANDREW, take: 10 });
    expect(s.invites_daily_limit).toBe(10);
    expect(s.items).toHaveLength(2);
    const t = await session(fakeDb({ seqs: [SEQ], rows: [row(1, "m2", ANDREW.id)], staff: { name: "Andrew Polturak", invites_per_day: 99, actions_per_day: 99 } }), { now: MON_10AM, me: { id: ANDREW.id, name: null } });
    expect(t.invites_daily_limit).toBe(50); // never above 50
    expect(t.daily_limit).toBe(99);
    const u = await session(fakeDb({ seqs: [SEQ], rows: [row(1, "m2", ANDREW.id)], staff: { name: "Andrew Polturak", invites_per_day: 500, actions_per_day: 500 } }), { now: MON_10AM, me: { id: ANDREW.id, name: null } });
    expect(u.invites_daily_limit).toBe(50);
    expect(u.daily_limit).toBe(100);
  });
  it("invitations come before profile visits, so visits never use up the day (BI_SERVER_LI_INVITES_FIRST_v1)", async () => {
    const g: Graph = { start: "v", nodes: { v: { kind: "visit", next: "inv" }, inv: { kind: "invite", text: "Hi {first_name}", next: "end" }, end: { kind: "end" } } };
    const rows = [...Array.from({ length: 6 }, (_, i) => row(i, "v")), row(20, "inv", TODD.id), row(21, "inv", TODD.id)];
    const s = await session(fakeDb({ seqs: [{ ...SEQ, graph: g }], rows }), { now: MON_10AM, me: TODD, take: 4 });
    expect(s.items.map((x: any) => x.kind)).toEqual(["invite", "invite", "visit", "visit"]);
  });
  it("stops at 40 actions a day", async () => {
    const s = await session(fakeDb({ seqs: [SEQ], rows: [row(1, "m2", TODD.id)], counts: { today: 40 } }), { now: MON_10AM, me: TODD });
    expect(s.items).toHaveLength(0);
  });
  it("team: a person Andrew already took is never given to Todd", async () => {
    const db = fakeDb({ seqs: [SEQ], rows: [row(1), row(2)], claimedBy: { e1: ANDREW.id } });
    const s = await session(db, { now: MON_10AM, me: TODD });
    expect(s.items.map((x: any) => x.enrollment_id)).toEqual(["e2"]);
    // only my own or unclaimed people are even looked at
    expect(db.calls.find((c) => c.sql.includes("WHERE q.seq_pos <= 300"))!.params[1]).toBe(TODD.id);
  });
  it("only sequences I'm on the team for", async () => {
    const s = await session(fakeDb({ seqs: [{ ...SEQ, team: [ANDREW] }], rows: [row(1)] }), { now: MON_10AM, me: TODD });
    expect(s.sequences).toBe(0);
    expect(s.items).toHaveLength(0);
  });
  it("moves people through waits and checks before listing them", async () => {
    const db = fakeDb({ seqs: [SEQ], rows: [], facts: [{ id: "e9", sequence_id: "s1", node_id: "acc", node_at: new Date(MON_10AM.getTime() - 5 * D), linkedin_status: "invited", has_email: false }] });
    await session(db, { now: MON_10AM, me: TODD });
    const up = db.calls.find((c) => c.sql.includes("SET node_id = $2, node_at = $3"))!;
    expect(up.params.slice(0, 2)).toEqual(["e9", "m3"]); // not accepted in 4 days -> InMail
  });
  it("an invitation to someone already connected is passed over", async () => {
    const db = fakeDb({ seqs: [SEQ], rows: [], facts: [{ id: "e8", sequence_id: "s1", node_id: "inv", node_at: new Date(MON_10AM.getTime() - 3 * H), linkedin_status: "connected", linkedin_status_at: new Date(MON_10AM.getTime() - 3 * H) }] });
    await session(db, { now: MON_10AM, me: TODD });
    expect(db.calls.find((c) => c.sql.includes("SET node_id = $2, node_at = $3"))!.params[1]).toBe("m2"); // accepted 3 h ago, waited 2 h
  });
});

describe("marking steps", () => {
  const ENR = { id: "e1", step: 0, status: "active", node_id: "inv", contact_id: "c1", sequence_id: "s1", graph: TODDS };
  it("an invitation sent records it on the contact and moves to the next step", async () => {
    const db = fakeDb({ enrollment: ENR });
    await markStep(db, "e1", "sent", TODD, "https://www.linkedin.com/in/jane");
    expect(db.calls.find((c) => c.sql.includes("INSERT INTO bi_li_actions"))!.params).toEqual(["e1", "s1", "c1", 0, "invite", "sent", TODD.id, "inv"]);
    expect(db.calls.find((c) => c.sql.includes("SET node_id = $2, node_at = now()"))!.params.slice(0, 2)).toEqual(["e1", "acc"]);
    expect(db.calls.find((c) => c.sql.includes("UPDATE bi_contacts SET linkedin_status"))!.params[1]).toBe("invited");
  });
  it("a reply with no 'If they replied' ahead ends it for them", async () => {
    const db = fakeDb({ enrollment: { ...ENR, node_id: "m2" } });
    await markReplied(db, "e1", TODD);
    const up = db.calls.find((c) => c.sql.includes("SET replied_at"))!;
    expect(up.params).toEqual(["e1", null]);
  });
  it("a reply goes to 'If they replied' when there is one", async () => {
    const db = fakeDb({ enrollment: { ...ENR, graph: defaultGraph(), node_id: "m4" } });
    await markReplied(db, "e1", TODD);
    expect(db.calls.find((c) => c.sql.includes("SET replied_at"))!.params).toEqual(["e1", null]); // m4 -> end, nothing ahead
    const db2 = fakeDb({ enrollment: { ...ENR, graph: defaultGraph(), node_id: "m2" } });
    await markReplied(db2, "e1", TODD);
    expect(db2.calls.find((c) => c.sql.includes("SET replied_at"))!.params).toEqual(["e1", "rep"]);
  });
  it("accepted connects the contact (If accepted then takes Yes)", async () => {
    const db = fakeDb({ enrollment: { id: "e1", contact_id: "c1", sequence_id: "s1", step: 1, node_id: "acc" } });
    await markAccepted(db, "e1", TODD);
    expect(db.calls.find((c) => c.sql.includes("UPDATE bi_contacts SET linkedin_status"))!.params[1]).toBe("connected");
  });
});

describe("connections and per-sequence limits", () => {
  const CONN: Graph = { start: "m1", connected_only: true, nodes: { m1: { kind: "message", text: "Hi {first_name}", next: "r" }, r: { kind: "if_replied", timeout_days: 5, yes: "e", no: "m2" }, m2: { kind: "message", text: "Following up", next: "e" }, e: { kind: "end" } } };
  it("a sequence for my connections can start with a message, and has no invitation", () => {
    expect(cleanGraph(CONN).ok).toBe(true);
    expect(cleanGraph({ ...CONN, connected_only: false }).ok).toBe(false); // a message to strangers
    expect(cleanGraph({ ...CONN, nodes: { ...CONN.nodes, i: { kind: "invite", text: "x", next: "m1" } }, start: "i" }).ok).toBe(false);
  });
  it("my connections go only to me", async () => {
    const db = fakeDb({ enrollSeq: { graph: CONN, connected_only: true } });
    expect(await enroll(db as any, "s9", { me: TODD })).toBe(7);
    const ins = db.calls.find((c) => c.sql.includes("INSERT INTO bi_li_enrollments"))!;
    expect(ins.sql).toContain("FROM bi_li_connections k");
    expect(ins.params.slice(4)).toEqual([TODD.id, TODD.name]);
  });
  it("other sequences leave out people who are someone's own connection", async () => {
    const db = fakeDb({ enrollSeq: { graph: TODDS, connected_only: false } });
    await enroll(db as any, "s1", { audience: "lenders" });
    expect(db.calls.find((c) => c.sql.includes("INSERT INTO bi_li_enrollments"))!.sql).toContain("NOT EXISTS (SELECT 1 FROM bi_li_connections k WHERE k.contact_id = c.id)");
  });
  it("each sequence's own invitations a day: 10 from the search, then none more from it today", async () => {
    const rows = [row(1), row(2), row(3)];
    const s = await session(fakeDb({ seqs: [{ ...SEQ, invites_per_day: 10 }], rows, perSeq: [{ s: "s1", n: 9 }] }), { now: MON_10AM, me: TODD });
    expect(s.items.filter((x: any) => x.kind === "invite")).toHaveLength(1);
  });
});

describe("Sales Navigator search link", () => {
  it("is the same search whatever page or session", () => {
    const a = "https://www.linkedin.com/sales/search/people?query=(filters%3AList((type%3ATITLE)))&sessionId=abc&page=2";
    const b = "https://www.linkedin.com/sales/search/people?page=5&query=(filters%3AList((type%3ATITLE)))&sessionId=zzz";
    expect(searchKey(a)).toBe(searchKey(b));
    expect(searchKey("https://www.linkedin.com/in/jane")).toBeNull();
    // the same search opened again gets a new recentSearchParam id
    const c = "https://www.linkedin.com/sales/search/people?query=(spellCorrectionEnabled%3Atrue%2CrecentSearchParam%3A(id%3A111%2CdoLogHistory%3Atrue)%2Ckeywords%3ASBA)&sessionId=x";
    const d = "https://www.linkedin.com/sales/search/people?query=(recentSearchParam%3A(id%3A999%2CdoLogHistory%3Atrue)%2Ckeywords%3ASBA)&page=3";
    expect(searchKey(c)).toBe(searchKey(d));
    expect(searchKey("https://evil.com/sales/search/people?query=x")).toBeNull();
  });
});

// BI_SERVER_LI_TITLE_FIT_v1 / BI_SERVER_LI_SEQ_FAIR_SHARE_v1 (Todd 2026-12-23)
describe("CRM people are invited only when their title fits a lender", () => {
  it("keeps lender titles and drops the Dec 23 misfits", () => {
    for (const t of ["VP SBA Business Lending Specialist", "Group Head Canadian Banking", "SVP, Credit Risk", "Chief Risk Officer", "President of Voyager Lending", "Commercial Loan Officer", "CFO"]) expect(titleFits(t)).toBe(true);
    for (const t of ["Passionate community builder", "Director, Sales & Marketing", "VP - Business Development at Colusa Indian Energy", "Growth Focused Leader | Changemaker | CEO", "CEO Housing Trust Fund", null, ""]) expect(titleFits(t)).toBe(false);
  });
  it("adding from the CRM filters by title; hand-picked people are not filtered", async () => {
    const db = fakeDb({ enrollSeq: { graph: TODDS } });
    await enroll(db, "11111111-1111-1111-1111-111111111111", {});
    expect(db.calls.find((c) => c.sql.includes("INSERT INTO bi_li_enrollments"))!.sql).toContain(TITLE_FIT_SQL);
    const db2 = fakeDb({ enrollSeq: { graph: TODDS } });
    await enroll(db2, "11111111-1111-1111-1111-111111111111", { contactIds: ["22222222-2222-2222-2222-222222222222"] });
    expect(db2.calls.find((c) => c.sql.includes("INSERT INTO bi_li_enrollments"))!.sql).not.toContain(TITLE_FIT_SQL);
  });
  it("the day's queue skips CRM people whose title doesn't fit (unless already invited) and takes up to 300 from each sequence", async () => {
    const db = fakeDb({ seqs: [SEQ], rows: [row(1)] });
    await session(db, { now: MON_10AM, me: TODD });
    const q = db.calls.find((c) => c.sql.includes("WHERE q.seq_pos <= 300"))!.sql;
    expect(q).toContain(`e.source IS DISTINCT FROM 'crm' OR coalesce(e.step, 0) > 0 OR ${TITLE_FIT_SQL}`);
    expect(q).toContain("PARTITION BY e.sequence_id");
    expect(q).not.toContain("LIMIT 400");
  });
});
