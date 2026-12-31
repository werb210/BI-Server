// BI_SERVER_UNIPILE_v1 (Todd 2026-12-18/20) - LinkedIn sequences that run themselves through Unipile.
//  - Each staff member with a linked Unipile account works their own people (the team split and all limits stay as in
//    sequences.ts: 20 invitations a day, ~100 a week, 40 actions a day, Monday-Friday 9-4 Alberta time).
//  - Engagement on LinkedIn = they read (seen) a message, reply or message us, or book. Accepting an invitation is NOT
//    engagement. Engagement stops the LinkedIn sequence and the email flows, and gives the owner a follow-up task.
//  - Email engagement = a click, reply or booking (opens do not count). A person whose email flow ended with none of
//    those moves to the "after email" LinkedIn sequence.
//  - A Sales Navigator search link brings people in: those in the CRM with an email go to the email flow (their lender
//    tag puts them in it), everyone else goes straight to the LinkedIn sequence.
import { crmSyncTick } from "./crmSync";
import { logger } from "../../platform/logger";
import { recordReply } from "../engagement/engagement";
import { markAccepted, markStep, session, type Me } from "./sequences";
import { graphOf } from "./sequences";
import { setLinkedInStatus } from "./connectQueue";
import { needRead, ReadBudgetSpent, takeReads } from "./readBudget";
import { getProfile, publicIdFromUrl, salesNavigatorSearch, searchPeople, sendInvitation, sendMessage, unipileConfigured, UnipileError, type LiUser } from "./unipile";

export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type TaskFn = (assigneeUserId: string, title: string, notes: string) => Promise<{ ok: boolean; error?: string }>;

export const MAX_VIDEO_BYTES = 20 * 1024 * 1024; // Unipile: all attachments together up to 20 MB

/** Staff with a linked Unipile account. */
export async function senders(db: Db): Promise<Array<{ user_id: string; user_name: string | null; account_id: string; own_provider_id: string | null }>> {
  return (await db.query(`SELECT user_id, user_name, account_id, own_provider_id FROM bi_li_unipile_accounts WHERE enabled`)).rows;
}

// BI_SERVER_LI_ACCOUNT_DISCONNECTED_v1 - Unipile's words when the LinkedIn session is gone.
export function isDisconnect(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? "");
  return (err instanceof UnipileError && err.status === 401)
    || /disconnected|unauthenticated user|SecurityException|credentials? (are )?(invalid|expired)|checkpoint|reconnect/i.test(msg);
}

/** A disconnected account waits 30 minutes between checks. */
export async function accountDue(db: Db, accountId: string, now: Date): Promise<boolean> {
  const r = (await db.query(`SELECT disconnected_at, disconnect_checked_at FROM bi_li_unipile_accounts WHERE account_id = $1`, [accountId])).rows[0];
  if (!r?.disconnected_at) return true;
  const last = r.disconnect_checked_at ? new Date(r.disconnect_checked_at).getTime() : 0;
  if (now.getTime() - last < 30 * 60_000) return false;
  await db.query(`UPDATE bi_li_unipile_accounts SET disconnect_checked_at = $2 WHERE account_id = $1`, [accountId, now]);
  return true;
}

async function markDisconnected(db: Db, task: TaskFn | null, s: { user_id: string; account_id: string }, why: string, now: Date) {
  const r = await db.query(
    `UPDATE bi_li_unipile_accounts SET disconnected_at = $2, disconnect_reason = $3, disconnect_checked_at = $2, updated_at = now()
      WHERE account_id = $1 AND disconnected_at IS NULL`, [s.account_id, now, why.slice(0, 300)]);
  if ((r.rowCount ?? 0) > 0) {
    logger.warn({ user: s.user_id, why: why.slice(0, 200) }, "linkedin.account_disconnected");
    if (task) await task(s.user_id, "Reconnect your LinkedIn in Unipile",
      "Unipile lost your LinkedIn session, so the automatic LinkedIn steps for you are paused. Open Unipile > Accounts, choose Reconnect on your LinkedIn account and sign in (LinkedIn may ask for a code). The steps pick up again by themselves within 30 minutes.").catch(() => undefined);
  }
}

async function logEvent(db: Db, e: { contactId: string | null; enrollmentId?: string | null; userId?: string | null; kind: string; externalId?: string | null; detail?: any; at?: Date }) {
  await db.query(
    `INSERT INTO bi_li_events (contact_id, enrollment_id, user_id, kind, at, external_id, detail)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::jsonb) ON CONFLICT DO NOTHING`,
    [e.contactId, e.enrollmentId ?? null, e.userId ?? null, e.kind, e.at ?? new Date(), e.externalId ?? null, JSON.stringify(e.detail ?? {})]);
  // On the contact's CRM timeline too.
  const words: Record<string, string> = { visit: "LinkedIn: viewed their profile", invite: "LinkedIn: invitation sent", accepted: "LinkedIn: accepted our invitation",
    message: "LinkedIn: message sent", video: "LinkedIn: video message sent", inmail: "LinkedIn: InMail sent", read: "LinkedIn: read our message", replied: "LinkedIn: replied" };
  if (e.contactId && words[e.kind]) {
    const text = e.detail?.text ? `${words[e.kind]}: "${String(e.detail.text).slice(0, 300)}"` : words[e.kind];
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1::uuid, $2, 'LinkedIn (Unipile)', 'linkedin', $3, $4, $5::jsonb)`,
      [e.contactId, e.userId ?? null, e.kind, text, JSON.stringify(e.detail ?? {})]);
  }
}

const norm = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
/** BI_SERVER_UNIPILE_LOOKUP_v1 - a search result is the person only if their first and last names both match, and,
 *  when we know their firm, the firm name shares a word with their current job. */
export function sameperson(u: LiUser, c: { first_name?: string | null; last_name?: string | null; full_name?: string | null; company?: string | null }): boolean {
  const parts = norm(c.full_name).split(" ").filter(Boolean);
  const first = norm(c.first_name) || parts[0] || "", last = norm(c.last_name) || parts[parts.length - 1] || "";
  const name = norm(u.display_name);
  if (!first || !last || !name.includes(first) || !name.includes(last)) return false;
  const firm = norm(c.company).split(" ").filter((w) => w.length > 3 && !["bank", "credit", "union", "financial", "capital", "group", "company", "corporation", "national"].includes(w));
  if (!firm.length) return true;
  const jobs = norm([u.headline, ...(u.work_experience ?? []).map((w) => w.company?.name)].join(" "));
  return firm.some((w) => jobs.includes(w));
}

/** The person's LinkedIn id (ACo...), looked up once and kept on the contact: from their profile link, or (with no
 *  link) by searching LinkedIn for their name and firm. */
async function providerIdFor(db: Db, accountId: string, contactId: string): Promise<string | null> {
  const c = (await db.query(
    `SELECT c.linkedin_provider_id, c.linkedin_url, c.full_name, c.first_name, c.last_name,
            coalesce(nullif(co.operating_name, ''), co.legal_name, c.organization_name) AS company
       FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id WHERE c.id = $1::uuid`, [contactId])).rows[0];
  if (c?.linkedin_provider_id) return c.linkedin_provider_id;
  const pub = publicIdFromUrl(c?.linkedin_url);
  if (!pub) {
    if (!c?.full_name) return null;
    await needRead(db, accountId, "profile"); // BI_SERVER_LI_READ_BUDGET_v1
    const found = (await searchPeople(accountId, [c.full_name, c.company].filter(Boolean).join(" "), 5)).find((u) => u?.id && sameperson(u, c));
    if (!found) return null;
    const link = found.profile_url || (found.public_identifier ? `https://www.linkedin.com/in/${found.public_identifier}` : null);
    await db.query(`UPDATE bi_contacts SET linkedin_provider_id = $2, linkedin_url = coalesce(linkedin_url, $3), updated_at = now() WHERE id = $1::uuid`, [contactId, found.id, link]);
    return found.id;
  }
  await needRead(db, accountId, "profile");
  const p = await getProfile(accountId, pub);
  if (!p?.id) return null;
  await db.query(`UPDATE bi_contacts SET linkedin_provider_id = $2 WHERE id = $1::uuid`, [contactId, p.id]);
  return p.id;
}

async function videoAttachment(db: Db, videoId: string | null | undefined) {
  if (!videoId) return null;
  const v = (await db.query(`SELECT name, content_type, content FROM bi_li_videos WHERE id = $1::uuid`, [videoId])).rows[0];
  if (!v) return null;
  const ext = v.content_type === "video/quicktime" ? "mov" : v.content_type === "video/webm" ? "webm" : "mp4";
  return { content: Buffer.from(v.content).toString("base64"), content_type: v.content_type, filename: `${String(v.name).replace(/[^\w.-]+/g, "_").slice(0, 60) || "video"}.${ext}` };
}

/** BI_SERVER_LI_HIGHER_LIMITS_v1 - LinkedIn's own weekly invitation limit: stop inviting for this sender until tomorrow
 *  (their other steps carry on) instead of marking the person skipped. */
export const INVITE_LIMIT = /(weekly|invitation)[^.]{0,30}limit|limit[_ ]?(exceeded|reached)|too many (invitations|requests)/i;
const invitePause = new Map<string, number>();
export function _resetInvitePause() { invitePause.clear(); subscriptionPause = 0; }
// BI_SERVER_LI_NO_SUBSCRIPTION_v1 (Dec 30 log) - with the Unipile plan lapsed, every pass retried the same message and
// logged "You must have an active subscription" 71 times in six hours. One warning, then nobody tries for an hour.
export const NO_SUBSCRIPTION = /active subscription/i;
let subscriptionPause = 0;
export const ALREADY_INVITED = /already[_ ]?invited|cannot[_ ]?resend|invitation[^.]*pending|pending[_ ]invitation/i;
export const PRODUCT_NOT_ENABLED = /product required for this action is not enabled|not enabled for this account/i;
/** Invite (or message) again using the person's classic LinkedIn id, found from their public profile link. */
async function retryWithClassicId(db: Db, s: { account_id: string }, it: { kind: string; contact_id: string; text?: string | null }): Promise<boolean> {
  if (it.kind !== "invite") return false;
  const c = (await db.query(`SELECT linkedin_provider_id, linkedin_url FROM bi_contacts WHERE id = $1::uuid`, [it.contact_id])).rows[0];
  const pub = publicIdFromUrl(c?.linkedin_url);
  if (!pub) return false;
  await needRead(db, s.account_id, "profile");
  const p = await getProfile(s.account_id, pub);
  if (!p?.id || p.id === c?.linkedin_provider_id) return false;
  await db.query(`UPDATE bi_contacts SET linkedin_provider_id = $2, updated_at = now() WHERE id = $1::uuid`, [it.contact_id, p.id]);
  await sendInvitation(s.account_id, p.id, it.text || null);
  return true;
}
export const ALREADY_CONNECTED = /already[_ ]?connected|first[_ -]?degree|already a connection/i;

// BI_SERVER_LI_SPREAD_v1 (2026-12-22) - one LinkedIn action at a time, spread over the working day (Dec 22: 14 invitations
// went out in 12 minutes after 9 am, the kind of burst LinkedIn flags). The gap is the day's 7 hours divided by the
// sender's daily allowance, never under 8 minutes, with a random part so the times do not look machine-made.
export const WORKDAY_MINUTES = 7 * 60;
export function gapMinutes(actionsPerDay: number, rand = Math.random()): number {
  const base = Math.max(4, WORKDAY_MINUTES / Math.max(1, actionsPerDay));
  return base * (0.7 + 0.6 * rand);
}
const nextAt = new Map<string, number>();
export async function senderReady(db: Db, userId: string, now: Date, rand = Math.random()): Promise<boolean> {
  const due = nextAt.get(userId);
  if (due !== undefined) return now.getTime() >= due;
  const r = (await db.query(
    `SELECT (SELECT max(done_at) FROM bi_li_actions WHERE done_by = $1 AND outcome = 'sent') AS last,
            (SELECT actions_per_day FROM bi_li_staff WHERE user_id = $1) AS per_day`, [userId])).rows[0] ?? {};
  const last = r.last ? new Date(r.last).getTime() : 0;
  const at = last + gapMinutes(Number(r.per_day) || 40, rand) * 60_000;
  nextAt.set(userId, at);
  return now.getTime() >= at;
}
async function planNext(db: Db, userId: string, now: Date) {
  const r = (await db.query(`SELECT actions_per_day FROM bi_li_staff WHERE user_id = $1`, [userId])).rows[0];
  nextAt.set(userId, now.getTime() + gapMinutes(Number(r?.actions_per_day) || 40) * 60_000);
}
export function _resetSpread() { nextAt.clear(); }

/** Do one sender's due LinkedIn steps (at most `take` this pass). Email and task steps stay with the person. */
export async function runSender(db: Db, s: { user_id: string; user_name: string | null; account_id: string }, opts: { now?: Date; take?: number; task?: TaskFn | null; maxDone?: number } = {}) {
  const me: Me = { id: s.user_id, name: s.user_name };
  const out = { done: 0, failed: 0, left_for_person: 0 };
  if (subscriptionPause > Date.now()) return out; // BI_SERVER_LI_NO_SUBSCRIPTION_v1
  const ses = await session(db, { me, now: opts.now, take: opts.take ?? 5 });
  if (!ses.open) return out;
  const autoSeqs = new Set((await db.query(`SELECT id::text FROM bi_li_sequences WHERE autopilot`)).rows.map((r) => r.id));
  for (const it of ses.items) {
    if (it.kind === "invite" && (invitePause.get(s.user_id) ?? 0) > Date.now()) continue; // BI_SERVER_LI_HIGHER_LIMITS_v1
    if (opts.maxDone !== undefined && out.done >= opts.maxDone) break; // BI_SERVER_LI_SPREAD_v1
    if (!autoSeqs.has(it.sequence_id)) continue;
    if (it.kind === "email" || it.kind === "task") { out.left_for_person++; continue; }
    try {
      const uid = await providerIdFor(db, s.account_id, it.contact_id);
      if (!uid) { await markStep(db, it.enrollment_id, "not_found", me, null); await logEvent(db, { contactId: it.contact_id, enrollmentId: it.enrollment_id, userId: s.user_id, kind: "failed", detail: { step: it.kind, why: "no LinkedIn profile link" } }); out.failed++; continue; }
      let detail: any = { step: it.kind, sequence: it.sequence };
      if (it.kind === "visit" || it.kind === "follow") { await needRead(db, s.account_id, "profile"); await getProfile(s.account_id, uid); }
      else if (it.kind === "invite") await sendInvitation(s.account_id, uid, it.text || null);
      else if (it.kind === "message" || it.kind === "inmail") {
        const r = await sendMessage(s.account_id, uid, it.text, { inmail: it.kind === "inmail" });
        detail = { ...detail, chat_id: r.chat_id ?? null, message_id: r.message_id ?? null, text: it.text.slice(0, 500) };
      } else if (it.kind === "video") {
        const seq = (await db.query(`SELECT graph, steps, invite_step FROM bi_li_sequences WHERE id = $1::uuid`, [it.sequence_id])).rows[0];
        const node = seq ? graphOf(seq).nodes[it.node_id] : null;
        const att = await videoAttachment(db, node?.video_id);
        if (!att) { out.left_for_person++; continue; }
        const r = await sendMessage(s.account_id, uid, it.text || "", { attachments: [att] });
        detail = { ...detail, chat_id: r.chat_id ?? null, message_id: r.message_id ?? null, video_id: node?.video_id, text: (it.text || "").slice(0, 500) };
      }
      await markStep(db, it.enrollment_id, "sent", me, null);
      await logEvent(db, { contactId: it.contact_id, enrollmentId: it.enrollment_id, userId: s.user_id, kind: it.kind, detail });
      out.done++;
      if (out.done === 1) await db.query(`UPDATE bi_li_unipile_accounts SET disconnected_at = NULL, disconnect_reason = NULL, warm_from = now() WHERE account_id = $1 AND disconnected_at IS NOT NULL`, [s.account_id]);
    } catch (err) {
      out.failed++;
      if (err instanceof ReadBudgetSpent) { out.failed--; break; } // today's LinkedIn reads are used: carry on tomorrow
      const msg = (err as Error)?.message ?? String(err);
      if (isDisconnect(err)) { await markDisconnected(db, opts.task ?? null, s, msg, opts.now ?? new Date()); break; } // BI_SERVER_LI_ACCOUNT_DISCONNECTED_v1
      if (NO_SUBSCRIPTION.test(msg)) { // BI_SERVER_LI_NO_SUBSCRIPTION_v1 - the plan, not this person: stop for an hour
        out.failed--;
        if (subscriptionPause <= Date.now()) logger.warn({ err: msg.slice(0, 200) }, "linkedin.autopilot.unipile_subscription_inactive");
        subscriptionPause = Date.now() + 3_600_000;
        break;
      }
      // BI_SERVER_LI_HAND_INVITES_v1 - invited or connected by hand already: keep them in the sequence (waiting for the
      // acceptance, or on to the after-acceptance message) instead of taking them out.
      if (it.kind === "invite" && err instanceof UnipileError && ALREADY_CONNECTED.test(msg)) { await markAccepted(db, it.enrollment_id, me).catch(() => undefined); out.failed--; continue; }
      if (it.kind === "invite" && err instanceof UnipileError && INVITE_LIMIT.test(msg) && !ALREADY_INVITED.test(msg)) {
        invitePause.set(s.user_id, Date.now() + 18 * 3_600_000); out.failed--;
        logger.warn({ user: s.user_id, err: msg.slice(0, 200) }, "linkedin.autopilot.invite_limit_reached");
        continue;
      }
      if (it.kind === "invite" && err instanceof UnipileError && ALREADY_INVITED.test(msg)) { await markStep(db, it.enrollment_id, "sent", me, null).catch(() => undefined); out.failed--; continue; }
      // BI_SERVER_LI_PRODUCT_NOT_ENABLED_v1 (Dec 24 log) - "The LinkedIn product required for this action is not enabled for
      // this account" came back for one person every pass; as a 403 it stopped the whole sender, so nothing else was sent
      // all day. The saved id is most likely a Sales Navigator one. Look the person up again by their public profile and
      // try once more; if that fails too, skip only this person and carry on with everyone else.
      if (err instanceof UnipileError && PRODUCT_NOT_ENABLED.test(msg)) {
        out.failed--;
        const retried = await retryWithClassicId(db, s, it).catch(() => false);
        if (retried) {
          await markStep(db, it.enrollment_id, "sent", me, null);
          await logEvent(db, { contactId: it.contact_id, enrollmentId: it.enrollment_id, userId: s.user_id, kind: it.kind, detail: { step: it.kind, sequence: it.sequence, retried: "classic_id" } });
          out.done++;
          continue;
        }
        logger.warn({ step: it.kind, contact: it.contact_id, err: msg.slice(0, 200) }, "linkedin.autopilot.product_not_enabled_skipped");
        await logEvent(db, { contactId: it.contact_id, enrollmentId: it.enrollment_id, userId: s.user_id, kind: "failed", detail: { step: it.kind, why: msg.slice(0, 300) } }).catch(() => undefined);
        await markStep(db, it.enrollment_id, "skipped", me, null).catch(() => undefined);
        continue;
      }
      logger.warn({ step: it.kind, contact: it.contact_id, err: msg }, "linkedin.autopilot.step_failed");
      await logEvent(db, { contactId: it.contact_id, enrollmentId: it.enrollment_id, userId: s.user_id, kind: "failed", detail: { step: it.kind, why: msg.slice(0, 300) } }).catch(() => undefined);
      // LinkedIn said no for good (profile gone): take them off this step; a passing error retries.
      if (err instanceof UnipileError && [400, 404, 409, 422].includes(err.status)) await markStep(db, it.enrollment_id, "skipped", me, null).catch(() => undefined);
      if (err instanceof UnipileError && (err.status === 401 || err.status === 403 || err.status === 429)) break; // account problem or rate limit: stop this sender for now
    }
  }
  return out;
}

/** Engagement: stop both channels, note it, and give the owner a task. Safe to call more than once. */
export async function engaged(db: Db, task: TaskFn | null, input: { contactId: string; how: "read" | "replied" | "booked" | "clicked"; at?: Date; text?: string | null; fallbackOwner?: string | null }) {
  const at = input.at ?? new Date();
  const en = await db.query(
    `UPDATE bi_li_enrollments SET status = 'engaged', engaged_at = coalesce(engaged_at, $2), engaged_how = coalesce(engaged_how, $3), updated_at = now()
      WHERE contact_id = $1::uuid AND status = 'active' RETURNING id::text, assigned_to, sequence_id::text`, [input.contactId, at, input.how]);
  await db.query(
    `UPDATE bi_flow_members SET status = 'stopped', stop_reason = 'engaged_linkedin', next_key = NULL, next_at = NULL, updated_at = now()
      WHERE contact_id = $1::uuid AND status IN ('active', 'done')`, [input.contactId]);
  const label = { read: "read our LinkedIn message", replied: "replied on LinkedIn", booked: "booked a meeting", clicked: "clicked a link" }[input.how];
  const c = (await db.query(`SELECT full_name, organization_name FROM bi_contacts WHERE id = $1::uuid`, [input.contactId])).rows[0] ?? {};
  if (!en.rows.length) {
    // BI_SERVER_LI_REPLY_TASK_v1 (Todd 2026-12-29) - a reply always needs a person. After a read has already stopped
    // the sequence there is no active enrollment, so a later reply made no task. Task the sequence's owner, else the
    // staff member whose LinkedIn received it.
    if (input.how !== "replied" || !task) return { stopped: 0 };
    const prev = (await db.query(
      `SELECT assigned_to FROM bi_li_enrollments WHERE contact_id = $1::uuid AND assigned_to IS NOT NULL ORDER BY updated_at DESC LIMIT 1`, [input.contactId])).rows[0];
    const who = prev?.assigned_to ?? input.fallbackOwner ?? null;
    if (who) {
      await task(who, `Reply on LinkedIn: ${c.full_name ?? "contact"}${c.organization_name ? ` (${c.organization_name})` : ""}`,
        `${c.full_name ?? "They"} replied on LinkedIn${input.text ? `:\n\n"${String(input.text).slice(0, 800)}"` : "."}\n\nReply to them yourself.`)
        .catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "linkedin.autopilot.task_failed"));
    }
    return { stopped: 0 };
  }
  await db.query(
    `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
     VALUES (gen_random_uuid(), $1::uuid, NULL, 'LinkedIn', 'note', 'engaged', $2, $3::jsonb)`,
    [input.contactId, `Engaged: ${label}. LinkedIn and email outreach have stopped so you can follow up yourself.`, JSON.stringify({ how: input.how, text: input.text ?? null })]);
  const owner = en.rows.find((r) => r.assigned_to)?.assigned_to;
  if (owner && task) {
    await task(owner, `Follow up: ${c.full_name ?? "contact"}${c.organization_name ? ` (${c.organization_name})` : ""} ${label}`,
      `${c.full_name ?? "They"} ${label}${input.text ? `:\n\n"${String(input.text).slice(0, 800)}"` : "."}\n\nAutomated LinkedIn and email outreach has stopped. Follow up personally.`)
      .catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "linkedin.autopilot.task_failed"));
  }
  return { stopped: en.rows.length };
}

/** BI_SERVER_LI_INBOUND_MATCH_v1 (Todd 2026-12-29) - a Sales Navigator reply carries a Sales Navigator sender id, not
 *  the classic one we store, so it matched nobody and was dropped (Keith Chesler, Dec 25). Fall back to the chat we
 *  already logged for this person (invite, read), then to their exact name. */
async function contactByChat(db: Db, chatId: string | null | undefined): Promise<string | null> {
  if (!chatId) return null;
  return (await db.query(
    `SELECT contact_id::text AS id FROM bi_li_events WHERE detail->>'chat_id' = $1 AND contact_id IS NOT NULL ORDER BY at DESC LIMIT 1`, [chatId])).rows[0]?.id ?? null;
}
async function contactByName(db: Db, name: string | null | undefined): Promise<string | null> {
  const n = String(name ?? "").trim();
  if (n.length < 4) return null;
  const r = await db.query(
    `SELECT id::text AS id FROM bi_contacts WHERE lower(full_name) = lower($1)
      ORDER BY (organization_name IS NOT NULL) DESC, created_at ASC LIMIT 2`, [n]);
  return r.rows[0]?.id ?? null;
}

/** BI_SERVER_LI_REPLY_PHONE_v1 (Todd 2026-12-29) - "Feel free to call me at 484-447-2530": the first North American
 *  number in a reply, as +1XXXXXXXXXX, or null. */
export function phoneInText(text: string): string | null {
  const m = String(text ?? "").match(/(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/);
  return m ? `+1${m[1]}${m[2]}${m[3]}` : null;
}

async function contactByProvider(db: Db, providerId: string | null | undefined): Promise<string | null> {
  if (!providerId) return null;
  return (await db.query(`SELECT id::text FROM bi_contacts WHERE linkedin_provider_id = $1 LIMIT 1`, [providerId])).rows[0]?.id ?? null;
}

/** One Unipile webhook delivery (already signature-checked). Unknown shapes are ignored. */
export async function handleWebhook(db: Db, task: TaskFn | null, ev: any): Promise<string> {
  const type = String(ev?.event ?? ev?.type ?? ev?.event_type ?? "");
  const accountId = String(ev?.account_id ?? ev?.payload?.account_id ?? "");
  const p = ev?.payload ?? ev?.data ?? {};
  const sender = (await db.query(`SELECT user_id, own_provider_id FROM bi_li_unipile_accounts WHERE account_id = $1`, [accountId])).rows[0];
  if (!sender) return "unknown_account";
  const own = sender.own_provider_id;
  if (type === "message.receipt.read") {
    const reader = String(p.user_id ?? "");
    if (!reader || reader === own) return "own_read";
    const cid = await contactByProvider(db, reader);
    if (!cid) return "no_contact";
    await logEvent(db, { contactId: cid, userId: sender.user_id, kind: "read", externalId: `${p.message_id ?? ""}:${reader}`, detail: { chat_id: p.chat_id, message_id: p.message_id }, at: p.timestamp ? new Date(p.timestamp) : undefined });
    await engaged(db, task, { contactId: cid, how: "read" });
    return "read";
  }
  if (type === "message.new") {
    const from = String(p.sender_id ?? p.sender?.id ?? p.sender?.attendee_provider_id ?? p.from?.id ?? "");
    if (p.is_sender === true || !from || from === own) return "own_message";
    const text = String(p.text ?? p.message ?? "").slice(0, 2000);
    const senderName = String(p.sender?.attendee_name ?? p.sender?.display_name ?? p.sender_name ?? p.attendee_name ?? "").trim();
    const cid = (await contactByProvider(db, from)) ?? (await contactByChat(db, p.chat_id)) ?? (await contactByName(db, senderName));
    if (!cid) {
      // BI_SERVER_LI_INBOUND_MATCH_v1 - never drop a reply: keep it and ask the sender's staff member to look.
      await logEvent(db, { contactId: null, userId: sender.user_id, kind: "replied_unmatched", externalId: String(p.id ?? p.message_id ?? "") || null, detail: { chat_id: p.chat_id, text, sender_name: senderName || null } });
      if (task && sender.user_id) await task(sender.user_id, `LinkedIn reply from ${senderName || "someone not in the CRM"}`, `${text.slice(0, 500)}\n\nThis person isn't matched to a CRM contact. Reply on LinkedIn and add them to the CRM.`).catch(() => null);
      return "unmatched_saved";
    }
    await logEvent(db, { contactId: cid, userId: sender.user_id, kind: "replied", externalId: String(p.id ?? p.message_id ?? "") || null, detail: { chat_id: p.chat_id, text } });
    await recordReply(db as any, { contactId: cid, at: new Date(p.timestamp ?? Date.now()), subject: "LinkedIn message", body: text, mailbox: "linkedin" }).catch(() => null);
    await db.query(`UPDATE bi_li_enrollments SET replied_at = coalesce(replied_at, now()) WHERE contact_id = $1::uuid AND status = 'active'`, [cid]);
    // BI_SERVER_LI_REPLY_PHONE_v1 - a number they give us goes on the contact when it has none.
    const phone = phoneInText(text);
    if (phone) await db.query(`UPDATE bi_contacts SET phone_e164 = $2 WHERE id = $1::uuid AND (phone_e164 IS NULL OR phone_e164 = '')`, [cid, phone]);
    await engaged(db, task, { contactId: cid, how: "replied", text, fallbackOwner: sender.user_id });
    return "replied";
  }
  if (type === "relation.new") {
    const uid = String(p.id ?? p.user_id ?? p.user?.id ?? "");
    let cid = await contactByProvider(db, uid);
    // BI_SERVER_UNIPILE_LOOKUP_v1 - a connection made by hand with someone not in the CRM is added (tagged
    // linkedin_connection, no lender tag, so no email flow starts until someone tags them).
    if (!cid && uid) {
      const u: LiUser = p?.display_name ? p
        : (await takeReads(db, accountId, "profile", 1).catch(() => 0)) > 0 ? await getProfile(accountId, uid).catch(() => ({ id: uid } as LiUser)) : ({ id: uid } as LiUser);
      const name = String(u.display_name ?? "").trim();
      if (!name) return "no_contact";
      // BI_SERVER_LI_INBOUND_MATCH_v1 - accepting our invite made a second contact when the ids didn't match: use the
      // person we already have, and keep their LinkedIn id so the next event matches directly.
      cid = await contactByName(db, name);
      if (cid) {
        await db.query(`UPDATE bi_contacts SET linkedin_provider_id = COALESCE(linkedin_provider_id, $2) WHERE id = $1::uuid`, [cid, uid]);
      } else {
        const parts = name.split(/\s+/);
        const job = (u.work_experience ?? []).find((w) => !w.ended_on) ?? null;
        const link = u.profile_url || (u.public_identifier ? `https://www.linkedin.com/in/${u.public_identifier}` : null);
        cid = (await db.query(
          `INSERT INTO bi_contacts (full_name, first_name, last_name, title, organization_name, linkedin_url, linkedin_provider_id, linkedin_status, linkedin_status_at, tags, source_first, outreach_status, outreach_updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'connected', now(), ARRAY['linkedin_connection']::text[], 'linkedin_connection', 'cold', now()) RETURNING id::text`,
          [name, parts[0] ?? null, parts.slice(1).join(" ") || null, job?.job_title ?? u.headline ?? null, job?.company?.name ?? null, link, uid])).rows[0]?.id ?? null;
      }
      if (!cid) return "no_contact";
    }
    await logEvent(db, { contactId: cid, userId: sender.user_id, kind: "accepted", externalId: `rel:${uid}:${accountId}` });
    const e = (await db.query(`SELECT id::text FROM bi_li_enrollments WHERE contact_id = $1::uuid AND status = 'active' ORDER BY created_at DESC LIMIT 1`, [cid])).rows[0];
    if (e) await markAccepted(db, e.id, { id: sender.user_id, name: null });
    else await setLinkedInStatus(db, cid!, "connected", sender.user_id, null, null);
    return "accepted";
  }
  return "ignored";
}

/** People whose email flow ended with no click, reply or booking move to the "after email" LinkedIn sequence. */
export async function moveFinishedEmailToLinkedIn(db: Db): Promise<number> {
  const seq = (await db.query(`SELECT id::text, graph, steps, invite_step FROM bi_li_sequences WHERE after_email AND status = 'active' ORDER BY created_at DESC LIMIT 1`)).rows[0];
  if (!seq) return 0;
  const start = graphOf(seq).start;
  const r = await db.query(
    `INSERT INTO bi_li_enrollments (sequence_id, contact_id, step, node_id, node_at, source)
     SELECT DISTINCT $1::uuid, m.contact_id, 0, $2, now(), 'after_email'
       FROM bi_flow_members m JOIN bi_contacts c ON c.id = m.contact_id
      WHERE m.status = 'done' AND m.last_sent_at < now() - interval '5 days'
        AND coalesce(c.outreach_excluded, false) = false AND c.linkedin_url IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM bi_engagement e WHERE e.contact_id = c.id AND (e.clicked_at IS NOT NULL OR e.replied_at IS NOT NULL OR e.booked_at IS NOT NULL OR e.met_at IS NOT NULL))
        AND NOT EXISTS (SELECT 1 FROM bi_li_enrollments x WHERE x.contact_id = c.id AND (x.status IN ('active', 'engaged') OR x.sequence_id = $1::uuid))
        AND NOT EXISTS (SELECT 1 FROM bi_flow_members y WHERE y.contact_id = c.id AND y.status = 'active')
      LIMIT 500
     ON CONFLICT (sequence_id, contact_id) DO NOTHING`, [seq.id, start]);
  return r.rowCount ?? 0;
}

const currentJob = (u: LiUser) => (u.work_experience ?? []).find((w) => !w.ended_on) ?? (u.work_experience ?? [])[0] ?? null;
const profileLink = (u: LiUser) => u.profile_url || (u.public_identifier ? `https://www.linkedin.com/in/${u.public_identifier}` : null);

/** "Tampa, Florida, United States" -> "United States"; Canada likewise; anything else -> null. */
export function countryFrom(location: string | null | undefined): string | null {
  const last = String(location ?? "").split(",").pop()?.trim().toLowerCase() ?? "";
  if (last === "united states" || last === "usa" || last === "us") return "United States";
  if (last === "canada") return "Canada";
  return null;
}

/** A Sales Navigator people-search link: every person found is matched to the CRM or added, then routed.
 *  BI_SERVER_LI_READ_BUDGET_v1 - runs a page at a time from the autopilot tick, out of the account's daily search
 *  allowance, and carries on the next day where it stopped (status 'waiting'). */
export async function runIntake(db: Db, intakeId: string, opts: { pause?: number } = {}) {
  const it = (await db.query(
    `SELECT i.id::text, i.url, i.sequence_id::text, i.user_id, i.user_name, i.tags, i.next_offset, i.max_people,
            i.found, i.matched, i.created, i.to_email, i.to_linkedin, a.account_id
       FROM bi_li_intakes i JOIN bi_li_unipile_accounts a ON a.user_id = i.user_id AND a.enabled AND a.disconnected_at IS NULL
      WHERE i.id = $1::uuid AND i.status IN ('queued', 'waiting', 'running')`, [intakeId])).rows[0];
  if (!it) return null;
  const counts = { found: Number(it.found), matched: Number(it.matched), created: Number(it.created), to_email: Number(it.to_email), to_linkedin: Number(it.to_linkedin) };
  const tags: string[] = Array.isArray(it.tags) && it.tags.length ? it.tags : ["lender"];
  let offset = Number(it.next_offset) || 0;
  const max = Math.max(1, Math.min(2500, Number(it.max_people) || 2500));
  let finished = false;
  const save = async (status: string, error: string | null, withEmail: string[]) => {
    await db.query(
      `UPDATE bi_li_intakes SET status = $2, error = $3, found = $4, matched = $5, created = $6, to_email = $7, to_linkedin = $8,
              next_offset = $9, email_contact_ids = email_contact_ids || $10::uuid[], finished_at = CASE WHEN $2 IN ('done', 'failed') THEN now() ELSE finished_at END
        WHERE id = $1::uuid`,
      [intakeId, status, error, counts.found, counts.matched, counts.created, counts.to_email, counts.to_linkedin, offset, withEmail]);
  };
  await db.query(`UPDATE bi_li_intakes SET status = 'running' WHERE id = $1::uuid`, [intakeId]);
  try {
    for (let pages = 0; offset < max; pages++) {
      const want = Math.min(50, max - offset);
      const granted = await takeReads(db, it.account_id, "search", want);
      if (granted < 1) break; // today's allowance is used: carry on tomorrow
      if (pages > 0) await new Promise((res) => setTimeout(res, opts.pause ?? 6500));
      const page = await salesNavigatorSearch(it.account_id, it.url, offset, granted);
      const toLinkedIn: string[] = [];
      const withEmail: string[] = [];
      for (const u of page.items) {
        counts.found++;
        const job = currentJob(u);
        const name = String(u.display_name ?? "").trim();
        if (!u.id || !name) continue;
        const link = profileLink(u);
        const company = job?.company?.name ?? null;
        let c = (await db.query(
          `SELECT id::text, coalesce(btrim(email), '') <> '' AS has_email, coalesce(btrim(country), '') = '' AS no_country FROM bi_contacts
            WHERE linkedin_provider_id = $1 OR ($2::text IS NOT NULL AND lower(rtrim(linkedin_url, '/')) = lower(rtrim($2, '/')))
               OR (lower(btrim(full_name)) = lower($3) AND $4::text IS NOT NULL AND lower(coalesce(organization_name, '')) = lower($4))
            ORDER BY (linkedin_provider_id = $1) DESC NULLS LAST LIMIT 1`, [u.id, link, name, company])).rows[0];
        if (c) {
          counts.matched++;
          await db.query(`UPDATE bi_contacts SET linkedin_provider_id = coalesce(linkedin_provider_id, $2), linkedin_url = coalesce(linkedin_url, $3),
                                 tags = (SELECT array_agg(DISTINCT t) FROM unnest(coalesce(tags, '{}') || $4::text[]) t), updated_at = now() WHERE id = $1::uuid`,
            [c.id, u.id, link, tags]);
          // BI_SERVER_INTAKE_EMAIL_STATUS_v1 - a blank country sent US people to the Canada flow; take it from LinkedIn.
          const country = countryFrom(u.location);
          if (c.no_country && country) await db.query(`UPDATE bi_contacts SET country = $2 WHERE id = $1::uuid AND coalesce(btrim(country), '') = ''`, [c.id, country]);
        } else {
          const parts = name.split(/\s+/);
          c = (await db.query(
            `INSERT INTO bi_contacts (full_name, first_name, last_name, title, organization_name, linkedin_url, linkedin_provider_id, tags, source_first, outreach_status, outreach_updated_at, country)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], 'sales_navigator', 'cold', now(), $9) RETURNING id::text, false AS has_email`,
            [name, parts[0] ?? null, parts.slice(1).join(" ") || null, job?.job_title ?? u.headline ?? null, company, link, u.id, tags, countryFrom(u.location)])).rows[0];
          counts.created++;
        }
        // With an email, the lender email flow takes them (their tag adds them within the hour); otherwise LinkedIn.
        if (c.has_email) { counts.to_email++; withEmail.push(c.id); }
        else { counts.to_linkedin++; toLinkedIn.push(c.id); }
      }
      offset += granted;
      if (toLinkedIn.length && it.sequence_id) {
        const seq = (await db.query(`SELECT graph, steps, invite_step FROM bi_li_sequences WHERE id = $1::uuid`, [it.sequence_id])).rows[0];
        const start = seq ? graphOf(seq).start : null;
        if (start) {
          await db.query(
            `INSERT INTO bi_li_enrollments (sequence_id, contact_id, step, node_id, node_at, source, assigned_to, assigned_name)
             -- With a team on the sequence, people are left unclaimed so each sender takes their share.
             SELECT $1::uuid, x, 0, $2, now(), 'sales_navigator',
                    CASE WHEN jsonb_array_length(coalesce((SELECT team FROM bi_li_sequences WHERE id = $1::uuid), '[]'::jsonb)) > 1 THEN NULL ELSE $4 END,
                    CASE WHEN jsonb_array_length(coalesce((SELECT team FROM bi_li_sequences WHERE id = $1::uuid), '[]'::jsonb)) > 1 THEN NULL ELSE $5 END
               FROM unnest($3::uuid[]) x
              WHERE NOT EXISTS (SELECT 1 FROM bi_li_enrollments e WHERE e.contact_id = x AND e.status IN ('active', 'engaged'))
             ON CONFLICT (sequence_id, contact_id) DO NOTHING`, [it.sequence_id, start, toLinkedIn, it.user_id, it.user_name]);
        }
      }
      await save("running", null, withEmail);
      if (page.items.length < granted) { finished = true; break; }
    }
    if (offset >= max) finished = true;
    await save(finished ? "done" : "waiting", null, []);
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).slice(0, 300);
    // A rate limit or a lost session pauses the search; it carries on later. Anything else stops it.
    const pause = (err instanceof UnipileError && err.status === 429) || isDisconnect(err);
    await save(pause ? "waiting" : "failed", msg, []);
  }
  return counts;
}

/** The autopilot tick: carry on any Sales Navigator search that still has people to bring in. */
let intakeBusy = false;
export async function continueIntakes(db: Db): Promise<void> {
  if (intakeBusy) return;
  intakeBusy = true;
  try {
    // 'running' here means a restart cut one short: only this process runs searches, and never two at once.
    const rows = (await db.query(`SELECT id::text FROM bi_li_intakes WHERE status IN ('queued', 'waiting', 'running') ORDER BY created_at LIMIT 3`)).rows;
    for (const r of rows) await runIntake(db, r.id).catch((err) => logger.warn({ err: (err as Error)?.message }, "unipile.intake_failed"));
  } finally { intakeBusy = false; }
}

/** Email engagement (a click, reply or booking after they joined the LinkedIn sequence) stops LinkedIn too. */
export async function stopLinkedInOnEmailEngagement(db: Db, task: TaskFn | null): Promise<number> {
  const { rows } = await db.query(
    `SELECT DISTINCT e.contact_id::text AS contact_id,
            CASE WHEN g.replied_at > e.created_at THEN 'replied' WHEN g.booked_at > e.created_at OR g.met_at > e.created_at THEN 'booked' ELSE 'clicked' END AS how
       FROM bi_li_enrollments e JOIN bi_engagement g ON g.contact_id = e.contact_id
      WHERE e.status = 'active' AND (g.clicked_at > e.created_at OR g.replied_at > e.created_at OR g.booked_at > e.created_at OR g.met_at > e.created_at)
      LIMIT 200`);
  for (const r of rows) await engaged(db, task, { contactId: r.contact_id, how: r.how });
  return rows.length;
}

/** The timed pass (every few minutes): each sender's due steps, and the email-to-LinkedIn move once an hour. */
let lastMove = 0;
export async function autopilotTick(db: Db, now = new Date(), task: TaskFn | null = null): Promise<void> {
  if (!unipileConfigured()) return;
  await stopLinkedInOnEmailEngagement(db, task).catch((err) => logger.warn({ err: (err as Error)?.message }, "linkedin.autopilot.email_engagement_failed"));
  for (const s of await senders(db)) {
    try {
      if (!(await accountDue(db, s.account_id, now))) continue;
      if (!(await senderReady(db, s.user_id, now))) continue; // BI_SERVER_LI_SPREAD_v1
      const r = await runSender(db, s, { now, take: 5, maxDone: 1, task });
      if (r.done > 0 || r.failed > 0) await planNext(db, s.user_id, now);
    }
    catch (err) { logger.warn({ user: s.user_id, err: (err as Error)?.message }, "linkedin.autopilot.sender_failed"); }
  }
  void continueIntakes(db); // BI_SERVER_LI_READ_BUDGET_v1 - Sales Navigator searches, a day's allowance at a time
  void crmSyncTick(db as any); // BI_SERVER_LI_CRM_SYNC_v1 - runs in the background; once a day per linked account
  if (now.getTime() - lastMove > 3_600_000) {
    lastMove = now.getTime();
    const n = await moveFinishedEmailToLinkedIn(db).catch((err) => { logger.warn({ err: (err as Error)?.message }, "linkedin.autopilot.after_email_failed"); return 0; });
    if (n) logger.info({ moved: n }, "linkedin.autopilot.after_email_moved");
  }
}
