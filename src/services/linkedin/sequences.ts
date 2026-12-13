// BI_SERVER_LINKEDIN_SEQUENCES_v1 (Todd 2026-12-13) - LinkedFusion-style LinkedIn sequences, run by a person.
// A sequence is an invitation step followed by message steps (each a number of days after the one before, and only once
// the invitation is accepted). The portal's session screen shows who is due, opens their profile, copies the wording, and
// moves on when the step is marked; nothing is sent to LinkedIn by the server. Limits: the sequence's daily limit
// (30-40, never above 40 across all sequences), LinkedIn's ~100 invitations a week, Monday to Friday 9 am to 4 pm.
import { isSendableAt, type SendWindow } from "../sequenceSchedule";
import { COMPANY_SQL, NAME_SQL, NOTE_MAX, WEEKLY_INVITE_LIMIT, fillWording, normalizeLinkedInUrl, openUrlFor, searchableCompany, setLinkedInStatus } from "./connectQueue";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
// BI_SERVER_LI_SEQUENCE_BUILDER_v1 - steps from the drag-and-drop builder: view profile and follow (before the
// invitation), the invitation (exactly one), and messages (after it is accepted). after_days = wait before the step.
export type StepKind = "visit" | "follow" | "invite" | "message";
export type Step = { kind: StepKind; after_days: number; text: string };
const KINDS: StepKind[] = ["visit", "follow", "invite", "message"];
export const SESSION_WINDOW: SendWindow = { startHour: 9, endHour: 16, weekdaysOnly: true };
export const MAX_PER_DAY = 40;
export const DEFAULT_PER_DAY = 35;
export const OUTCOMES = ["sent", "skipped", "not_found", "replied"] as const;
export type Outcome = (typeof OUTCOMES)[number];

// BI_SERVER_LI_SEQUENCE_BUILDER_v1 (Todd: "I want contacts only") - a "contact" whose name is just the firm's name is
// not a person and never goes into a LinkedIn list.
export const PERSON_SQL = `lower(btrim(coalesce(${NAME_SQL}, ''))) NOT IN (lower(btrim(coalesce(co.operating_name, ''))), lower(btrim(coalesce(co.legal_name, ''))), lower(btrim(coalesce(c.organization_name, ''))))`;
const LENDER_SQL = `(c.outreach_segment = 'lender' OR c.promoted_lender_id IS NOT NULL OR c.tags && ARRAY['lender','bank','credit_union']::text[]
  OR co.kind IN ('lender', 'bank') OR co.tags && ARRAY['lender','bank','credit_union']::text[])`;

/** Tidies the steps from the builder: exactly one invitation; view profile / follow only before it, messages only
 *  after it; the note within LinkedIn's limit; messages need wording. */
export function cleanSteps(raw: unknown): { ok: true; steps: Step[]; invite_step: number } | { ok: false; message: string } {
  const list = Array.isArray(raw) ? raw.slice(0, 15) : [];
  const steps: Step[] = list.map((s: any) => ({
    // Old saved sequences had no kind on the first step: it was the invitation.
    kind: (KINDS as string[]).includes(String(s?.kind)) ? (String(s.kind) as StepKind) : "message",
    after_days: Math.max(0, Math.min(60, Math.floor(Number(s?.after_days) || 0))),
    text: String(s?.text ?? "").replace(/\r\n/g, "\n").trim().slice(0, 3000),
  }));
  const invites = steps.filter((x) => x.kind === "invite").length;
  if (invites !== 1) return { ok: false, message: "A sequence needs one connection invitation step." };
  const at = steps.findIndex((x) => x.kind === "invite");
  if (steps.slice(0, at).some((x) => x.kind === "message")) return { ok: false, message: "Messages go after the invitation (LinkedIn only lets you message connections)." };
  if (steps.slice(at + 1).some((x) => x.kind === "visit" || x.kind === "follow")) return { ok: false, message: "View profile and Follow go before the invitation." };
  if (steps[at]!.text.length > NOTE_MAX) return { ok: false, message: `LinkedIn allows ${NOTE_MAX} characters in a connection note.` };
  if (steps.some((x) => x.kind === "message" && !x.text)) return { ok: false, message: "Each message step needs its wording." };
  for (const x of steps) if (x.kind === "visit" || x.kind === "follow") x.text = "";
  return { ok: true, steps, invite_step: at };
}
export const perDay = (n: unknown) => Math.max(1, Math.min(MAX_PER_DAY, Math.floor(Number(n) || DEFAULT_PER_DAY)));

export async function listSequences(db: Db) {
  const { rows } = await db.query(
    `SELECT s.id::text, s.name, s.status, s.daily_limit, s.steps, s.invite_step, s.created_at,
            count(e.id)::int AS enrolled,
            count(e.id) FILTER (WHERE e.status = 'active')::int AS active,
            count(e.id) FILTER (WHERE e.status = 'replied')::int AS replied,
            count(e.id) FILTER (WHERE e.status = 'done')::int AS finished,
            count(e.id) FILTER (WHERE e.step > s.invite_step AND c.linkedin_status = 'connected')::int AS accepted,
            (SELECT count(*)::int FROM bi_li_actions a WHERE a.sequence_id = s.id AND a.kind = 'invite' AND a.outcome = 'sent') AS invites_sent,
            (SELECT count(*)::int FROM bi_li_actions a WHERE a.sequence_id = s.id AND a.kind = 'message' AND a.outcome = 'sent') AS messages_sent,
            (SELECT count(*)::int FROM bi_li_actions a WHERE a.sequence_id = s.id AND a.outcome = 'sent' AND a.done_at >= date_trunc('day', now())) AS today
       FROM bi_li_sequences s
       LEFT JOIN bi_li_enrollments e ON e.sequence_id = s.id
       LEFT JOIN bi_contacts c ON c.id = e.contact_id
      WHERE s.status <> 'archived'
      GROUP BY s.id ORDER BY s.created_at DESC`);
  return rows.map((r) => ({ ...r, acceptance_rate: r.invites_sent ? Math.round((100 * r.accepted) / r.invites_sent) : 0 }));
}

/** Adds people to a sequence: lenders and banks not yet invited (or just those with no email, or given ids). Someone
 *  already connected starts at the first message; someone already in a running sequence is left where they are. */
export async function enroll(db: Db, sequenceId: string, opts: { audience?: string; contactIds?: string[]; limit?: number }): Promise<number> {
  const limit = Math.max(1, Math.min(5000, Math.floor(Number(opts.limit) || 500)));
  const ids = (opts.contactIds ?? []).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 5000);
  const who = ids.length ? `c.id = ANY($3::uuid[])` : `${LENDER_SQL} ${opts.audience === "no_email" ? "AND coalesce(btrim(c.email), '') = ''" : ""}`;
  const r = await db.query(
    `INSERT INTO bi_li_enrollments (sequence_id, contact_id, step, last_done_at)
     SELECT $1::uuid, c.id, CASE WHEN c.linkedin_status = 'connected' THEN (SELECT invite_step + 1 FROM bi_li_sequences WHERE id = $1::uuid) ELSE 0 END,
            CASE WHEN c.linkedin_status = 'connected' THEN now() - interval '365 days' ELSE NULL END
       FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE ${who} AND coalesce(c.outreach_excluded, false) = false AND ${NAME_SQL} IS NOT NULL AND ${PERSON_SQL}
        AND (c.linkedin_status IS NULL OR c.linkedin_status = 'connected')
        AND NOT EXISTS (SELECT 1 FROM bi_li_enrollments x JOIN bi_li_sequences xs ON xs.id = x.sequence_id
                         WHERE x.contact_id = c.id AND x.status = 'active' AND xs.status <> 'archived')
      ORDER BY (c.linkedin_url IS NULL), c.updated_at DESC NULLS LAST
      LIMIT $2
     ON CONFLICT (sequence_id, contact_id) DO NOTHING`,
    ids.length ? [sequenceId, limit, ids] : [sequenceId, limit]);
  return r.rowCount ?? 0;
}

async function doneToday(db: Db): Promise<number> {
  return Number((await db.query(`SELECT count(*)::int AS n FROM bi_li_actions WHERE outcome = 'sent' AND done_at >= date_trunc('day', now())`)).rows[0]?.n ?? 0);
}
async function invitesThisWeek(db: Db): Promise<number> {
  return Number((await db.query(`SELECT count(*)::int AS n FROM bi_contacts WHERE linkedin_status = 'invited' AND linkedin_status_at > now() - interval '7 days'`)).rows[0]?.n ?? 0);
}

/** Who is due now: follow-up messages first (to people who accepted), then invitations, lenders and banks first. */
export async function session(db: Db, opts: { now?: Date; myName?: string | null; take?: number } = {}) {
  const now = opts.now ?? new Date();
  const seqs = (await db.query(`SELECT id::text, name, daily_limit, steps FROM bi_li_sequences WHERE status = 'active'`)).rows;
  const limit = Math.min(MAX_PER_DAY, Math.max(0, ...seqs.map((s) => perDay(s.daily_limit))));
  const today = await doneToday(db), week = await invitesThisWeek(db);
  const base = { open: isSendableAt(now, SESSION_WINDOW), hours: "Monday to Friday, 9 am to 4 pm", done_today: today, daily_limit: limit,
    invites_this_week: week, weekly_invite_limit: WEEKLY_INVITE_LIMIT, sequences: seqs.length };
  const room = Math.max(0, limit - today);
  if (!base.open || !seqs.length || room === 0) return { ...base, items: [] as any[] };
  const take = Math.min(room, Math.max(1, Math.floor(Number(opts.take) || 10)));
  const { rows } = await db.query(
    `SELECT e.id::text AS enrollment_id, e.step, s.id::text AS sequence_id, s.name AS sequence, s.steps, s.invite_step,
            c.id::text AS contact_id, ${NAME_SQL} AS name, c.first_name, c.title, c.email, c.linkedin_url, c.linkedin_status, ${COMPANY_SQL} AS company,
            CASE WHEN ${LENDER_SQL} THEN 0 ELSE 1 END AS rank
       FROM bi_li_enrollments e
       JOIN bi_li_sequences s ON s.id = e.sequence_id AND s.status = 'active'
       JOIN bi_contacts c ON c.id = e.contact_id
       LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE e.status = 'active' AND coalesce(c.outreach_excluded, false) = false
        AND e.step < jsonb_array_length(s.steps)
        AND ${PERSON_SQL}
        AND coalesce(e.last_done_at, '-infinity') <= now() - make_interval(days => coalesce((s.steps->e.step->>'after_days')::int, 0))
        AND (
          e.step < s.invite_step
          OR (e.step = s.invite_step AND c.linkedin_status IS NULL AND $2::boolean)
          OR (e.step > s.invite_step AND c.linkedin_status = 'connected')
        )
      ORDER BY (e.step <= s.invite_step), rank, e.created_at
      LIMIT $1`,
    [take, week < WEEKLY_INVITE_LIMIT]);
  const items = rows.map((r) => {
    const step = (r.steps ?? [])[r.step] ?? { kind: "message", text: "" };
    // {first_name} {company} {my_name}; {{first_name}} as in the email flows works too.
    const text = fillWording(String(step.text ?? "").replace(/\{\{(\w+)\}\}/g, "{$1}"), { first_name: r.first_name, name: r.name, company: searchableCompany(r.company, r.email), my_name: opts.myName });
    return {
      enrollment_id: r.enrollment_id, contact_id: r.contact_id, sequence_id: r.sequence_id, sequence: r.sequence,
      step: r.step, steps: (r.steps ?? []).length, kind: String(step.kind ?? (r.step === Number(r.invite_step ?? 0) ? "invite" : "message")),
      name: r.name, company_name: r.company ?? null, job_title: r.title ?? null,
      linkedin_url: normalizeLinkedInUrl(r.linkedin_url), open_url: openUrlFor({ linkedin_url: r.linkedin_url, name: r.name, company: r.company, email: r.email }),
      text: step.kind === "invite" ? text.slice(0, NOTE_MAX) : text,
    };
  });
  return { ...base, items };
}

/** The person marked a step. "sent" moves them on (an invitation also records it on the contact); "replied" ends the
 *  sequence for them; "skipped" and "not_found" take them out of it. */
export async function markStep(db: Db, enrollmentId: string, outcome: Outcome, who: string | null, linkedinUrl: string | null) {
  const e = (await db.query(
    `SELECT e.id::text, e.step, e.status, e.contact_id::text, s.id::text AS sequence_id, jsonb_array_length(s.steps) AS n,
            s.steps->e.step->>'kind' AS step_kind, s.invite_step
       FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id WHERE e.id = $1::uuid`, [enrollmentId])).rows[0];
  if (!e) return null;
  const kind: StepKind = (KINDS as string[]).includes(String(e.step_kind)) ? e.step_kind : e.step === Number(e.invite_step ?? 0) ? "invite" : "message";
  await db.query(`INSERT INTO bi_li_actions (enrollment_id, sequence_id, contact_id, step, kind, outcome, done_by) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7)`,
    [e.id, e.sequence_id, e.contact_id, e.step, kind, outcome, who]);
  if (outcome === "sent") {
    const next = e.step + 1;
    await db.query(`UPDATE bi_li_enrollments SET step = $2, status = CASE WHEN $2 >= $3 THEN 'done' ELSE 'active' END, last_done_at = now(), updated_at = now() WHERE id = $1::uuid`,
      [e.id, next, e.n]);
    if (kind === "invite") await setLinkedInStatus(db, e.contact_id, "invited", who, linkedinUrl, null);
    else if (linkedinUrl) await db.query(`UPDATE bi_contacts SET linkedin_url = coalesce($2, linkedin_url) WHERE id = $1::uuid`, [e.contact_id, linkedinUrl]);
  } else {
    await db.query(`UPDATE bi_li_enrollments SET status = $2, updated_at = now() WHERE id = $1::uuid`, [e.id, outcome === "replied" ? "replied" : outcome]);
    if (outcome === "skipped" && kind === "invite") await setLinkedInStatus(db, e.contact_id, "skipped", who, linkedinUrl, null);
  }
  return { ok: true, kind, outcome };
}

/** Invitations waiting to be accepted (oldest first), so the person can tick the ones LinkedIn shows as accepted. */
export async function pendingAccepts(db: Db) {
  const { rows } = await db.query(
    `SELECT e.id::text AS enrollment_id, c.id::text AS contact_id, ${NAME_SQL} AS name, ${COMPANY_SQL} AS company, c.linkedin_url, c.linkedin_status_at AS invited_at, s.name AS sequence
       FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id = e.sequence_id
       JOIN bi_contacts c ON c.id = e.contact_id LEFT JOIN bi_companies co ON co.id = c.company_id
      WHERE e.status = 'active' AND e.step > s.invite_step AND c.linkedin_status = 'invited'
      ORDER BY c.linkedin_status_at LIMIT 300`);
  return rows.map((r) => ({ ...r, linkedin_url: normalizeLinkedInUrl(r.linkedin_url) }));
}
export async function markAccepted(db: Db, enrollmentId: string, who: string | null) {
  const e = (await db.query(`SELECT id::text, contact_id::text, sequence_id::text, step FROM bi_li_enrollments WHERE id = $1::uuid`, [enrollmentId])).rows[0];
  if (!e) return null;
  await setLinkedInStatus(db, e.contact_id, "connected", who, null, null);
  // The first message's "days after" counts from the day it was accepted.
  await db.query(`UPDATE bi_li_enrollments SET last_done_at = now(), updated_at = now() WHERE id = $1::uuid`, [e.id]);
  await db.query(`INSERT INTO bi_li_actions (enrollment_id, sequence_id, contact_id, step, kind, outcome, done_by) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'accept', 'accepted', $5)`,
    [e.id, e.sequence_id, e.contact_id, e.step, who]);
  return { ok: true };
}
