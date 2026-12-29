// BI_SERVER_LINKEDIN_SEQUENCES_v1 (Todd 2026-12-13) - LinkedFusion-style LinkedIn sequences, run by a person.
// BI_SERVER_LI_IF_THEN_v1 - the flow is an if/then graph (sequenceGraph.ts). A team (Todd and Andrew) works a sequence
// together: each person in it is worked by one of them only, so nobody gets an invitation from both. Every action in the
// session screen comes with a link that opens the page to do it on; nothing is sent to LinkedIn by the server.
// Limits per person: 40 actions a day, 20 invitations a day and ~100 a week; Monday to Friday 9 am to 4 pm.
import { isSendableAt, type SendWindow } from "../sequenceSchedule";
import { COMPANY_SQL, NAME_SQL, NOTE_MAX, WEEKLY_INVITE_LIMIT, fillWording, normalizeLinkedInUrl, openUrlFor, searchableCompany, setLinkedInStatus } from "./connectQueue";
import { advance, cleanGraph, defaultGraph, graphFromSteps, isAction, nextOf, nodeForStep, replyTarget, type Graph } from "./sequenceGraph";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type Me = { id: string | null; name: string | null };
// BI_SERVER_LI_LOCAL_DAY_v1 (Dec 23) - "today" for LinkedIn counts and limits is the Regina day (the sending window's
// zone), not the UTC day: at 6 pm Edmonton every figure on the page dropped to 0.
export const SESSION_WINDOW: SendWindow = { startHour: 9, endHour: 16, weekdaysOnly: true };
// BI_SERVER_LI_HIGHER_LIMITS_v1 (Todd 2026-12-22) - his mature account runs 50 invitations and 100 actions a day; new
// staff still start at 20 and 40, and each person's own numbers are set on their row in bi_li_staff.
export const MAX_PER_DAY = 100;         // most actions per person per day
export const DEFAULT_ACTIONS = 40;      // a new person's actions per day
export const INVITES_MAX = 50;          // most invitations per person per day
export const INVITES_PER_DAY = 20;      // a new person's invitations per day (Todd: "20 invites a day each")
export const WEEKLY_INVITES_MAX = 250;
export const DEFAULT_PER_DAY = 35;
export const OUTCOMES = ["sent", "skipped", "not_found", "replied"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export { cleanGraph, defaultGraph };

// BI_SERVER_LI_SEQUENCE_BUILDER_v1 (Todd: "I want contacts only") - a "contact" whose name is just the firm's name is
// not a person and never goes into a LinkedIn list.
export const PERSON_SQL = `lower(btrim(coalesce(${NAME_SQL}, ''))) NOT IN (lower(btrim(coalesce(co.operating_name, ''))), lower(btrim(coalesce(co.legal_name, ''))), lower(btrim(coalesce(c.organization_name, ''))))`;
const LENDER_SQL = `(c.outreach_segment = 'lender' OR c.promoted_lender_id IS NOT NULL OR c.tags && ARRAY['lender','bank','credit_union']::text[]
  OR co.kind IN ('lender', 'bank') OR co.tags && ARRAY['lender','bank','credit_union']::text[])`;
// BI_SERVER_LI_TITLE_FIT_v1 (Todd 2026-12-23) - people from the CRM are invited only when their job title fits a lender
// (Dec 23: invitations went to a "community builder", a housing trust CEO and a sales director). People already invited
// keep their later steps; a Sales Navigator search or hand-picked people are not filtered (the search already is).
export const TITLE_FIT_RE = "(lend|loan|credit|sba|bank|underwrit|commercial|financ|capital|portfolio|treasury|mortgage|leasing|factoring|cfo|risk)";
export const TITLE_FIT_SQL = `coalesce(c.title, '') ~* '${TITLE_FIT_RE}'`;
export const titleFits = (t: string | null | undefined) => new RegExp(TITLE_FIT_RE, "i").test(t ?? "");
export const perDay = (n: unknown) => Math.max(1, Math.min(MAX_PER_DAY, Math.floor(Number(n) || DEFAULT_PER_DAY)));

/** Earlier straight-line steps (kept so an old saved sequence can still be edited): one invitation, messages after it. */
export function cleanSteps(raw: unknown): { ok: true; graph: Graph } | { ok: false; message: string } {
  const list = Array.isArray(raw) ? raw.slice(0, 15) : [];
  const at = list.findIndex((s: any) => s?.kind === "invite");
  if (at < 0 || list.filter((s: any) => s?.kind === "invite").length !== 1) return { ok: false, message: "A sequence needs one connection invitation step." };
  const r = cleanGraph(graphFromSteps(list, at));
  return r.ok ? r : { ok: false, message: r.message };
}

export const graphOf = (s: { graph?: any; steps?: any; invite_step?: any }): Graph =>
  s.graph && s.graph.nodes ? (s.graph as Graph) : graphFromSteps(s.steps ?? [], Number(s.invite_step ?? 0));
const teamOf = (s: { team?: any }): { id: string; name: string | null }[] => (Array.isArray(s.team) ? s.team : []).filter((t: any) => t?.id).map((t: any) => ({ id: String(t.id), name: t.name ?? null }));
/** A sequence is worked by its team; with no team yet, by whoever made it (and anyone, for the earliest ones). */
const mine = (s: any, me: Me) => { const t = teamOf(s); return t.length ? t.some((x) => x.id === me.id) : !s.created_by || s.created_by === me.id; };

/** Sales Navigator search links compared without the page number and session id. */
export function searchKey(raw: unknown): string | null {
  try {
    const u = new URL(String(raw ?? "").trim());
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname) || !u.pathname.startsWith("/sales/search")) return null;
    // The query carries a per-visit recentSearchParam id and spell-correction flag: leave them out so the same search
    // matches whenever it is opened again.
    const tidy = (k: string, v: string) => k !== "query" ? v : v.replace(/recentSearchParam:\([^)]*\),?/g, "").replace(/spellCorrectionEnabled:(true|false),?/g, "").replace(/\(,/g, "(").replace(/,\)/g, ")");
    const keep = ["query", "savedSearchId", "keywords"].map((k) => [k, u.searchParams.get(k) ? tidy(k, u.searchParams.get(k)!) : null]).filter(([, v]) => v);
    return `${u.pathname.replace(/\/$/, "")}?${keep.map(([k, v]) => `${k}=${v}`).join("&")}`;
  } catch { return null; }
}

export async function listSequences(db: Db) {
  const { rows } = await db.query(
    `SELECT s.id::text, s.name, s.status, s.daily_limit, s.steps, s.invite_step, s.graph, s.team, s.search_url, s.created_by, s.created_at, s.connected_only, s.invites_per_day, s.autopilot, s.after_email,
            count(e.id)::int AS enrolled,
            count(e.id) FILTER (WHERE e.status = 'active')::int AS active,
            count(e.id) FILTER (WHERE e.replied_at IS NOT NULL OR e.status = 'replied')::int AS replied,
            count(e.id) FILTER (WHERE e.status = 'done')::int AS finished,
            count(e.id) FILTER (WHERE e.source = 'sales_navigator')::int AS from_search,
            (SELECT count(*)::int FROM bi_li_actions a WHERE a.sequence_id = s.id AND a.kind = 'invite' AND a.outcome = 'sent') AS invites_sent,
            -- BI_SERVER_LI_ACCEPTANCES_v1 - accepted: an acceptance recorded, or invited by this sequence and now a connection.
            (SELECT count(DISTINCT a.contact_id)::int FROM bi_li_actions a JOIN bi_contacts c ON c.id = a.contact_id
              WHERE a.sequence_id = s.id AND (a.kind = 'accept' OR (a.kind = 'invite' AND a.outcome = 'sent' AND c.linkedin_status = 'connected'))) AS accepted,
            (SELECT count(*)::int FROM bi_li_actions a WHERE a.sequence_id = s.id AND a.kind IN ('message','inmail','email') AND a.outcome = 'sent') AS messages_sent,
            (SELECT count(*)::int FROM bi_li_actions a WHERE a.sequence_id = s.id AND a.outcome = 'sent' AND a.done_at >= (date_trunc('day', now() AT TIME ZONE 'America/Regina') AT TIME ZONE 'America/Regina')) AS today
       FROM bi_li_sequences s
       LEFT JOIN bi_li_enrollments e ON e.sequence_id = s.id
      WHERE s.status <> 'archived'
      GROUP BY s.id ORDER BY s.created_at DESC`);
  return rows.map((r) => {
    const { steps: _s, invite_step: _i, ...rest } = r;
    return { ...rest, graph: graphOf(r), team: teamOf(r), acceptance_rate: r.invites_sent ? Math.round((100 * r.accepted) / r.invites_sent) : 0 };
  });
}

/** Adds people to a sequence: lenders and banks not yet invited (or just those with no email, or given ids). Someone in
 *  another running sequence is left where they are, so two people never work the same contact. */
export async function enroll(db: Db, sequenceId: string, opts: { audience?: string; contactIds?: string[]; limit?: number; source?: string; me?: Me }): Promise<number> {
  const limit = Math.max(1, Math.min(5000, Math.floor(Number(opts.limit) || 500)));
  const ids = (opts.contactIds ?? []).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 5000);
  const seq = (await db.query(`SELECT graph, steps, invite_step, connected_only FROM bi_li_sequences WHERE id = $1::uuid`, [sequenceId])).rows[0];
  if (!seq) return 0;
  const start = graphOf(seq).start;
  // BI_SERVER_LI_CONNECTIONS_v1 - "my connections": only people I imported as my connections, and they stay mine.
  if (seq.connected_only) {
    if (!opts.me?.id) return 0;
    const pick = ids.length ? `AND k.contact_id = ANY($4::uuid[])` : "";
    const r0 = await db.query(
      `INSERT INTO bi_li_enrollments (sequence_id, contact_id, step, node_id, node_at, source, assigned_to, assigned_name)
       SELECT $1::uuid, k.contact_id, 0, $3, now(), 'connections', $5, $6
         FROM bi_li_connections k JOIN bi_contacts c ON c.id = k.contact_id
        WHERE k.user_id = $5 ${pick} AND coalesce(c.outreach_excluded, false) = false
          AND NOT EXISTS (SELECT 1 FROM bi_li_enrollments x JOIN bi_li_sequences xs ON xs.id = x.sequence_id
                           WHERE x.contact_id = c.id AND x.status = 'active' AND xs.status <> 'archived')
        ORDER BY k.connected_on DESC NULLS LAST
        LIMIT $2
       ON CONFLICT (sequence_id, contact_id) DO NOTHING`,
      [sequenceId, limit, start, ids.length ? ids : null, opts.me.id, opts.me.name ?? null]);
    return r0.rowCount ?? 0;
  }
  // BI_SERVER_LI_EMAIL_RULE_v1 (Todd 2026-12-20) - people with an email get the email flow, never LinkedIn at the same time.
  // They reach LinkedIn only through "after the email flow", once their emails have finished.
  const who = `${ids.length ? `c.id = ANY($5::uuid[])` : `${LENDER_SQL} AND ${TITLE_FIT_SQL}`} AND coalesce(btrim(c.email), '') = ''`;
  const params: unknown[] = [sequenceId, limit, start, opts.source ?? (ids.length ? "picked" : "crm")];
  if (ids.length) params.push(ids);
  const r = await db.query(
    `INSERT INTO bi_li_enrollments (sequence_id, contact_id, step, node_id, node_at, source)
     SELECT $1::uuid, c.id, 0, $3, now(), $4
       FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE ${who} AND coalesce(c.outreach_excluded, false) = false AND ${NAME_SQL} IS NOT NULL AND ${PERSON_SQL}
        AND (c.linkedin_status IS NULL OR c.linkedin_status = 'connected')
        AND NOT EXISTS (SELECT 1 FROM bi_li_connections k WHERE k.contact_id = c.id) -- someone's own connection: their connections sequence
        AND NOT EXISTS (SELECT 1 FROM bi_li_enrollments x JOIN bi_li_sequences xs ON xs.id = x.sequence_id
                         WHERE x.contact_id = c.id AND x.status = 'active' AND xs.status <> 'archived')
      ORDER BY (c.linkedin_url IS NULL), c.updated_at DESC NULLS LAST
      LIMIT $2
     ON CONFLICT (sequence_id, contact_id) DO NOTHING`, params);
  return r.rowCount ?? 0;
}

/** BI_SERVER_LI_MY_LIMITS_v1 - my own limits and name (set from the portal). Never above LinkedIn-safe maximums. */
export async function myProfile(db: Db, me: Me) {
  const r = me.id ? (await db.query(`SELECT name, invites_per_day, actions_per_day, weekly_invites FROM bi_li_staff WHERE user_id = $1`, [me.id])).rows[0] : undefined;
  return {
    name: (r?.name as string | null) ?? me.name ?? null,
    invites_per_day: Math.max(0, Math.min(INVITES_MAX, Number(r?.invites_per_day ?? INVITES_PER_DAY))),
    actions_per_day: Math.max(1, Math.min(MAX_PER_DAY, Number(r?.actions_per_day ?? DEFAULT_ACTIONS))),
    weekly_invites: Math.max(0, Math.min(WEEKLY_INVITES_MAX, Number(r?.weekly_invites ?? WEEKLY_INVITE_LIMIT))),
  };
}
export async function saveMyProfile(db: Db, me: Me, b: { name?: unknown; invites_per_day?: unknown; actions_per_day?: unknown }) {
  if (!me.id) return null;
  const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 120) : null;
  const inv = b.invites_per_day === undefined ? null : Math.max(0, Math.min(INVITES_MAX, Math.floor(Number(b.invites_per_day) || 0)));
  const act = b.actions_per_day === undefined ? null : Math.max(1, Math.min(MAX_PER_DAY, Math.floor(Number(b.actions_per_day) || DEFAULT_ACTIONS)));
  await db.query(
    `INSERT INTO bi_li_staff (user_id, name, invites_per_day, actions_per_day) VALUES ($1, $2, coalesce($3, ${INVITES_PER_DAY}), coalesce($4, ${DEFAULT_ACTIONS}))
     ON CONFLICT (user_id) DO UPDATE SET name = coalesce($2, bi_li_staff.name), invites_per_day = coalesce($3, bi_li_staff.invites_per_day),
       actions_per_day = coalesce($4, bi_li_staff.actions_per_day), updated_at = now()`, [me.id, name, inv, act]);
  if (name) await db.query(
    `UPDATE bi_li_sequences SET team = (SELECT coalesce(jsonb_agg(CASE WHEN t->>'id' = $1 THEN jsonb_set(t, '{name}', to_jsonb($2::text)) ELSE t END), '[]'::jsonb) FROM jsonb_array_elements(team) t)
      WHERE team @> jsonb_build_array(jsonb_build_object('id', $1::text))`, [me.id, name]);
  return myProfile(db, me);
}

export async function myCounts(db: Db, me: Me) {
  const r = (await db.query(
    `SELECT count(*) FILTER (WHERE done_at >= (date_trunc('day', now() AT TIME ZONE 'America/Regina') AT TIME ZONE 'America/Regina'))::int AS today,
            count(*) FILTER (WHERE kind = 'invite' AND done_at >= (date_trunc('day', now() AT TIME ZONE 'America/Regina') AT TIME ZONE 'America/Regina'))::int AS invites_today,
            count(*) FILTER (WHERE kind = 'invite' AND done_at > now() - interval '7 days')::int AS invites_week
       FROM bi_li_actions WHERE outcome = 'sent' AND done_by IS NOT DISTINCT FROM $1 AND done_at > now() - interval '7 days'`, [me.id])).rows[0] ?? {};
  return { today: Number(r.today ?? 0), invitesToday: Number(r.invites_today ?? 0), invitesWeek: Number(r.invites_week ?? 0) };
}

/** BI_SERVER_LI_TODAY_v1 - what the autopilot did for this person today, read-only (claims nobody), so the portal can
 *  show that LinkedIn is working: steps by kind, invitations, and how many people are lined up for their invitation. */
export async function todaySummary(db: Db, me: Me) {
  const prof = await myProfile(db, me);
  const c = await myCounts(db, me);
  const kinds: Record<string, number> = {};
  for (const r of (await db.query(`SELECT kind, count(*)::int AS n FROM bi_li_actions WHERE outcome = 'sent' AND done_by IS NOT DISTINCT FROM $1 AND done_at >= (date_trunc('day', now() AT TIME ZONE 'America/Regina') AT TIME ZONE 'America/Regina') GROUP BY kind`, [me.id])).rows) kinds[String(r.kind)] = Number(r.n);
  const waiting = (await db.query(
    `SELECT count(*)::int AS n FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id AND s.status = 'active'
      WHERE e.status = 'active' AND e.assigned_to IS NOT DISTINCT FROM $1 AND (e.node_id = 'invite' OR (s.graph->'nodes'->e.node_id->>'next') = 'invite')`, [me.id])).rows[0];
  return { done_today: c.today, daily_limit: prof.actions_per_day, invites_today: c.invitesToday, invites_daily_limit: prof.invites_per_day,
    invites_this_week: c.invitesWeek, weekly_invite_limit: prof.weekly_invites, kinds, lined_up_for_invite: Number(waiting?.n ?? 0) };
}

/** Moves everyone in these sequences through waits and if/then checks. An invitation to someone already invited or
 *  connected is passed over. */
async function advanceAll(db: Db, seqs: any[], me: Me, now: Date): Promise<void> {
  if (!seqs.length) return;
  const byId = new Map(seqs.map((s) => [s.id, s]));
  const { rows } = await db.query(
    `SELECT e.id::text, e.sequence_id::text, e.node_id, e.node_at, e.step, e.last_done_at, e.created_at, e.replied_at,
            c.linkedin_status, c.linkedin_status_at, coalesce(btrim(c.email), '') <> '' AS has_email
       FROM bi_li_enrollments e JOIN bi_contacts c ON c.id = e.contact_id
      WHERE e.status = 'active' AND e.sequence_id = ANY($1::uuid[]) AND (e.assigned_to IS NULL OR e.assigned_to = $2)
      LIMIT 5000`, [seqs.map((s) => s.id), me.id]);
  for (const e of rows) {
    const s = byId.get(e.sequence_id); const g: Graph = s.g;
    let node = e.node_id ?? nodeForStep(s.steps, Number(s.invite_step ?? 0), Number(e.step ?? 0));
    let at = new Date(e.node_at ?? e.last_done_at ?? e.created_at).getTime();
    const facts = { now: now.getTime(), nodeAt: at, connected: e.linkedin_status === "connected", connectedAt: e.linkedin_status_at ? new Date(e.linkedin_status_at).getTime() : null,
      replied: !!e.replied_at, repliedAt: e.replied_at ? new Date(e.replied_at).getTime() : null, hasEmail: !!e.has_email };
    let r = advance(g, node, facts);
    for (let i = 0; i < 3 && !r.done && g.nodes[r.node]?.kind === "invite" && (e.linkedin_status === "invited" || e.linkedin_status === "connected"); i++) {
      const nx = nextOf(g, r.node);
      r = nx ? advance(g, nx, { ...facts, nodeAt: Math.max(r.at, facts.connectedAt ?? r.at) }) : { node: r.node, at: r.at, done: true };
    }
    if (r.node !== e.node_id || r.done || !e.node_id) {
      await db.query(`UPDATE bi_li_enrollments SET node_id = $2, node_at = $3, status = CASE WHEN $4 THEN 'done' ELSE status END, updated_at = now() WHERE id = $1::uuid`,
        [e.id, r.node, new Date(r.at), r.done]);
    }
  }
}

function openFor(kind: string, r: any, text: string, subject: string): string {
  if (kind === "email") return `mailto:${encodeURIComponent(r.email ?? "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
  if (kind === "inmail") return r.linkedin_sales_url || `https://www.linkedin.com/sales/search/people?keywords=${encodeURIComponent([r.name, searchableCompany(r.company, r.email)].filter(Boolean).join(" "))}`;
  return openUrlFor({ linkedin_url: r.linkedin_url, name: r.name, company: r.company, email: r.email });
}

/** Who is due for me now: messages to people who accepted first, then other steps, then invitations. Each comes with
 *  the link to open and the wording to paste. */
export async function session(db: Db, opts: { now?: Date; me?: Me; myName?: string | null; take?: number } = {}) {
  const now = opts.now ?? new Date();
  const me0: Me = opts.me ?? { id: null, name: opts.myName ?? null };
  const prof = await myProfile(db, me0);
  const me: Me = { id: me0.id, name: prof.name };
  const all = (await db.query(`SELECT id::text, name, daily_limit, steps, invite_step, graph, team, created_by, invites_per_day FROM bi_li_sequences WHERE status = 'active'`)).rows;
  const seqs = all.filter((s) => mine(s, me)).map((s) => ({ ...s, g: graphOf(s) }));
  const c = await myCounts(db, me);
  const base = { open: isSendableAt(now, SESSION_WINDOW), hours: "Monday to Friday, 9 am to 4 pm", done_today: c.today, daily_limit: prof.actions_per_day,
    invites_today: c.invitesToday, invites_daily_limit: prof.invites_per_day, invites_this_week: c.invitesWeek, weekly_invite_limit: prof.weekly_invites, sequences: seqs.length };
  const room = Math.max(0, prof.actions_per_day - c.today);
  if (!base.open || !seqs.length || room === 0) return { ...base, items: [] as any[] };
  await advanceAll(db, seqs, me, now);
  const inviteRoom = Math.max(0, Math.min(prof.invites_per_day - c.invitesToday, prof.weekly_invites - c.invitesWeek));
  const take = Math.min(room, Math.max(1, Math.floor(Number(opts.take) || 10)));
  const byId = new Map(seqs.map((s) => [s.id, s]));
  // BI_SERVER_LI_SEQ_FAIR_SHARE_v1 (Dec 23) - up to 300 people from EACH sequence. One overall LIMIT 400 filled up with the
  // oldest sequence (2,505 CRM people), so once that sequence hit its 10 invitations, "PGI lenders and banks" got none.
  const { rows } = await db.query(
    `SELECT * FROM (
     SELECT e.id::text AS enrollment_id, e.node_id, e.assigned_to, s.id::text AS sequence_id, s.name AS sequence,
            c.id::text AS contact_id, ${NAME_SQL} AS name, c.first_name, c.title, c.email, c.linkedin_url, c.linkedin_sales_url, c.linkedin_status, ${COMPANY_SQL} AS company,
            CASE WHEN ${LENDER_SQL} THEN 0 ELSE 1 END AS rank, e.created_at,
            row_number() OVER (PARTITION BY e.sequence_id ORDER BY (e.assigned_to IS NULL), CASE WHEN ${LENDER_SQL} THEN 0 ELSE 1 END, e.created_at) AS seq_pos
       FROM bi_li_enrollments e
       JOIN bi_li_sequences s ON s.id = e.sequence_id AND s.status = 'active'
       JOIN bi_contacts c ON c.id = e.contact_id
       LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE e.status = 'active' AND e.sequence_id = ANY($1::uuid[]) AND (e.assigned_to IS NULL OR e.assigned_to = $2)
        AND coalesce(c.outreach_excluded, false) = false AND ${PERSON_SQL}
        AND (e.source IS DISTINCT FROM 'crm' OR coalesce(e.step, 0) > 0 OR ${TITLE_FIT_SQL})
     ) q WHERE q.seq_pos <= 300
      ORDER BY (q.assigned_to IS NULL), q.rank, q.created_at`, [seqs.map((s) => s.id), me.id]);
  const due = takeTurns(rows.map((r) => ({ r, n: byId.get(r.sequence_id)!.g.nodes[r.node_id] }))
    .filter(({ n }) => n && isAction(n.kind)));
  const items: any[] = [];
  let invites = 0;
  // BI_SERVER_LI_CONNECTIONS_v1 - each sequence's own invitations a day (per person), e.g. 10 from the search, 10 from the CRM.
  const perSeq = new Map<string, number>();
  for (const x of (await db.query(`SELECT sequence_id::text AS s, count(*)::int AS n FROM bi_li_actions WHERE kind = 'invite' AND outcome = 'sent' AND done_by IS NOT DISTINCT FROM $1 AND done_at >= (date_trunc('day', now() AT TIME ZONE 'America/Regina') AT TIME ZONE 'America/Regina') GROUP BY sequence_id`, [me.id])).rows) perSeq.set(x.s, Number(x.n));
  for (const { r, n } of due) {
    if (items.length >= take) break;
    if (n!.kind === "invite" && invites >= inviteRoom) continue;
    const cap = byId.get(r.sequence_id)?.invites_per_day;
    if (n!.kind === "invite" && cap != null && (perSeq.get(r.sequence_id) ?? 0) >= Number(cap)) continue;
    if (!r.assigned_to) { // claim them, so the rest of the team never gets the same person
      const cl = await db.query(`UPDATE bi_li_enrollments SET assigned_to = $2, assigned_name = $3 WHERE id = $1::uuid AND assigned_to IS NULL RETURNING id`, [r.enrollment_id, me.id, me.name]);
      if (!cl.rowCount) continue;
    }
    if (n!.kind === "invite") { invites++; perSeq.set(r.sequence_id, (perSeq.get(r.sequence_id) ?? 0) + 1); }
    const fill = (t: string) => fillWording(String(t ?? "").replace(/\{\{(\w+)\}\}/g, "{$1}"), { first_name: r.first_name, name: r.name, company: searchableCompany(r.company, r.email), my_name: me.name, contact_id: r.contact_id, my_id: me.id });
    const text = fill(n!.text ?? ""), subject = fill(n!.subject ?? "");
    items.push({
      enrollment_id: r.enrollment_id, contact_id: r.contact_id, sequence_id: r.sequence_id, sequence: r.sequence,
      node_id: r.node_id, kind: n!.kind, name: r.name, company_name: r.company ?? null, job_title: r.title ?? null, email: r.email ?? null,
      linkedin_url: normalizeLinkedInUrl(r.linkedin_url), open_url: openFor(n!.kind, r, text, subject),
      subject: subject || null, text: n!.kind === "invite" ? text.slice(0, NOTE_MAX) : text,
    });
  }
  return { ...base, items };
}
// BI_SERVER_LI_SEQ_TAKE_TURNS_v1 (Dec 23 4 pm check) - steps of one kind now take turns between the sequences. Sorted by
// kind alone, the oldest sequence's people always came first, so "PGI CRM - no email" used every visit (44 of them) and
// "PGI lenders and banks" got nothing all day: no visits, so nobody reached its invitation step either.
export function takeTurns<T extends { r: { sequence_id: string }; n?: { kind: string } | null }>(items: T[]): T[] {
  const byKind = new Map<number, Map<string, T[]>>();
  for (const it of items) {
    const k = order(it.n!.kind);
    const seqs = byKind.get(k) ?? new Map<string, T[]>();
    const list = seqs.get(it.r.sequence_id) ?? [];
    list.push(it); seqs.set(it.r.sequence_id, list); byKind.set(k, seqs);
  }
  const out: T[] = [];
  for (const k of [...byKind.keys()].sort((a, b) => a - b)) {
    const lists = [...byKind.get(k)!.values()];
    for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
  }
  return out;
}
// BI_SERVER_LI_INVITES_FIRST_v1 - invitations come before visits, or the day's visits use the whole allowance and no
// invitation ever goes (Dec 21: 40 visits, 0 invitations, 57 people waiting).
const order = (k: string) => ({ message: 0, video: 0, email: 1, inmail: 2, task: 3, invite: 4, visit: 5, follow: 6 } as Record<string, number>)[k] ?? 9;

/** The person marked a step. "sent" moves them on (an invitation also records it on the contact); "replied" takes the
 *  "If they replied -> Yes" path ahead (or ends it); "skipped" and "not_found" take them out of the sequence. */
export async function markStep(db: Db, enrollmentId: string, outcome: Outcome, whoOrMe: string | Me | null, linkedinUrl: string | null) {
  const me: Me = typeof whoOrMe === "object" && whoOrMe ? whoOrMe : { id: (whoOrMe as string) ?? null, name: null };
  const e = (await db.query(
    `SELECT e.id::text, e.step, e.status, e.node_id, e.contact_id::text, s.id::text AS sequence_id, s.graph, s.steps, s.invite_step
       FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id WHERE e.id = $1::uuid`, [enrollmentId])).rows[0];
  if (!e) return null;
  const g = graphOf(e);
  const node = e.node_id ?? nodeForStep(e.steps, Number(e.invite_step ?? 0), Number(e.step ?? 0));
  const kind = g.nodes[node]?.kind ?? "message";
  await db.query(`INSERT INTO bi_li_actions (enrollment_id, sequence_id, contact_id, step, kind, outcome, done_by, node_id) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8)`,
    [e.id, e.sequence_id, e.contact_id, Number(e.step ?? 0), kind, outcome, me.id, node]);
  if (outcome === "sent") {
    const next = nextOf(g, node);
    await db.query(`UPDATE bi_li_enrollments SET node_id = $2, node_at = now(), step = step + 1, last_done_at = now(), status = CASE WHEN $3 THEN 'done' ELSE 'active' END,
                           assigned_to = coalesce(assigned_to, $4), assigned_name = coalesce(assigned_name, $5), updated_at = now() WHERE id = $1::uuid`,
      [e.id, next ?? node, !next || g.nodes[next]?.kind === "end", me.id, me.name]);
    if (kind === "invite") await setLinkedInStatus(db, e.contact_id, "invited", me.id, linkedinUrl, null);
    else if (linkedinUrl) await db.query(`UPDATE bi_contacts SET linkedin_url = coalesce($2, linkedin_url) WHERE id = $1::uuid`, [e.contact_id, linkedinUrl]);
  } else if (outcome === "replied") {
    await markReplied(db, e.id, me);
  } else {
    await db.query(`UPDATE bi_li_enrollments SET status = $2, updated_at = now() WHERE id = $1::uuid`, [e.id, outcome]);
    if (outcome === "skipped" && kind === "invite") await setLinkedInStatus(db, e.contact_id, "skipped", me.id, linkedinUrl, null);
  }
  return { ok: true, kind, outcome };
}

/** They replied: the nearest "If they replied" ahead takes Yes; with none ahead, the sequence ends for them. */
export async function markReplied(db: Db, enrollmentId: string, me: Me) {
  const e = (await db.query(`SELECT e.id::text, e.node_id, e.step, e.contact_id::text, e.sequence_id::text, s.graph, s.steps, s.invite_step
                               FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id WHERE e.id = $1::uuid`, [enrollmentId])).rows[0];
  if (!e) return null;
  const g = graphOf(e);
  const node = e.node_id ?? nodeForStep(e.steps, Number(e.invite_step ?? 0), Number(e.step ?? 0));
  const target = replyTarget(g, node);
  await db.query(`UPDATE bi_li_enrollments SET replied_at = coalesce(replied_at, now()), node_id = coalesce($2, node_id), node_at = now(),
                         status = CASE WHEN $2::text IS NULL THEN 'replied' ELSE status END, updated_at = now() WHERE id = $1::uuid`, [e.id, target]);
  await db.query(`INSERT INTO bi_li_actions (enrollment_id, sequence_id, contact_id, step, kind, outcome, done_by, node_id) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'reply', 'replied', $5, $6)`,
    [e.id, e.sequence_id, e.contact_id, Number(e.step ?? 0), me.id, node]);
  return { ok: true };
}

/** People waiting on LinkedIn: invitations not yet accepted (tick Accepted) and messages not yet answered (tick They
 *  replied). Only the ones I'm working, oldest first. */
export async function pendingAccepts(db: Db, me?: Me) {
  const { rows } = await db.query(
    `SELECT e.id::text AS enrollment_id, e.node_id, e.node_at, s.graph, s.steps, s.invite_step, c.id::text AS contact_id, ${NAME_SQL} AS name, ${COMPANY_SQL} AS company,
            c.linkedin_url, c.linkedin_status, c.linkedin_status_at AS invited_at, s.name AS sequence
       FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id
       JOIN bi_contacts c ON c.id = e.contact_id LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE e.status = 'active' AND ($1::text IS NULL OR e.assigned_to IS NULL OR e.assigned_to = $1)
      ORDER BY e.node_at NULLS FIRST LIMIT 600`, [me?.id ?? null]);
  const out: any[] = [];
  for (const r of rows) {
    const g = graphOf(r);
    const kind = r.node_id ? g.nodes[r.node_id]?.kind : (r.linkedin_status === "invited" ? "if_accepted" : null);
    const waiting = kind === "if_accepted" && r.linkedin_status === "invited" ? "accept" : kind === "if_replied" ? "reply" : null;
    if (!waiting) continue;
    out.push({ enrollment_id: r.enrollment_id, contact_id: r.contact_id, name: r.name, company: r.company, sequence: r.sequence, waiting_for: waiting,
      since: r.node_at ?? r.invited_at, invited_at: r.invited_at, linkedin_url: normalizeLinkedInUrl(r.linkedin_url) });
    if (out.length >= 300) break;
  }
  return out;
}
export async function markAccepted(db: Db, enrollmentId: string, whoOrMe: string | Me | null) {
  const me: Me = typeof whoOrMe === "object" && whoOrMe ? whoOrMe : { id: (whoOrMe as string) ?? null, name: null };
  const e = (await db.query(`SELECT id::text, contact_id::text, sequence_id::text, step, node_id FROM bi_li_enrollments WHERE id = $1::uuid`, [enrollmentId])).rows[0];
  if (!e) return null;
  await setLinkedInStatus(db, e.contact_id, "connected", me.id, null, null);
  // "If accepted" now takes Yes, and a wait after it (e.g. 2 hours) counts from now.
  await db.query(`UPDATE bi_li_enrollments SET last_done_at = now(), updated_at = now() WHERE id = $1::uuid`, [e.id]);
  await db.query(`INSERT INTO bi_li_actions (enrollment_id, sequence_id, contact_id, step, kind, outcome, done_by, node_id) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'accept', 'accepted', $5, $6)`,
    [e.id, e.sequence_id, e.contact_id, Number(e.step ?? 0), me.id, e.node_id]);
  return { ok: true };
}

/** The sequence a Sales Navigator results page belongs to (its saved search link), if any. */
export async function sequenceForSearch(db: Db, pageUrl: unknown): Promise<string | null> {
  const key = searchKey(pageUrl); if (!key) return null;
  const { rows } = await db.query(`SELECT id::text, search_url FROM bi_li_sequences WHERE status <> 'archived' AND search_url IS NOT NULL ORDER BY created_at DESC`);
  return rows.find((r) => searchKey(r.search_url) === key)?.id ?? null;
}
