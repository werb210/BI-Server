// BI_SERVER_EMAIL_FLOWS_v1 - runs the email flows (services/flows/flowEngine.ts has the rules).
// Every minute: read new opens and clicks, ask for a call on a real click, start today's new people, send what is due.
// Both deployment slots run this worker, so a tick only works while it holds a database advisory lock.
import type { Pool, PoolClient } from "pg";
import { pool as defaultPool } from "../db";
import { greetingName } from "../services/personName";
import { logger } from "../platform/logger";
import { isSendableAt } from "../services/sequenceSchedule";
import { packUrl } from "../services/pgiPack/pack"; // BI_SERVER_PGI_PACK_v1
import { biSendgridFrom, mergeFields, sendBiMarketingEmail, sendgridConfigured } from "../services/biSendgridService";
import {
  FLOW_WINDOW, dailyNewCap, endsFirstRoundUnopened, flowJobId, htmlToText, isFlowKey, nextAfterSend, onClick, onOpen, parseFlowJobId, secondAddressStartAt, withFooter,
  type Click, type FlowKey, type Track,
} from "../services/flows/flowEngine";
import { pgiMarketingHeld } from "../lib/pgiMarketingHold";
import { loadAttachments, type FlowAttachment } from "../services/flows/flowAttachments";
import { createTask } from "./marketingWorker";
import { addRunningAudiences } from "../services/flows/flowAudience"; // BI_SERVER_FLOWS_AUTO_ADD_v1
import { intakeToken, intakeUrl, syncRegister } from "../services/pgiRegister/register"; // BI_SERVER_PGI_REGISTER_v1
import { recordReply } from "../services/engagement/engagement"; // BI_SERVER_ENGAGEMENT_v1
import { isHelpDeskReply, isRoleAddress, resumeAt, returnDate } from "../services/flows/autoReplies"; // BI_SERVER_AUTO_REPLY_RULES_v1

type Db = Pick<Pool, "query"> | Pick<PoolClient, "query">;
export type FlowDeps = {
  send: (m: { to: string; subject: string; html: string; text: string; fromName: string; replyTo?: string; customArgs: Record<string, string>; attachments?: FlowAttachment[] }) => Promise<unknown>;
  /** BI_SERVER_FLOW_ATTACHMENTS_v1 - reads the collateral PDFs a flow email carries. */
  attachments?: (ids: unknown) => Promise<FlowAttachment[]>;
  task: (assigneeUserId: string, title: string, notes: string) => Promise<{ ok: boolean; error?: string }>;
  /** Who has emailed this mailbox since a time (BF-Server reads the connected Microsoft 365 mailbox). */
  replies?: (mailbox: string, since: Date) => Promise<{ connected: boolean; replies: FlowReply[] }>;
};
// BI_SERVER_AUTO_REPLY_REFERRALS_v1 - an auto-reply can say the person has left and name colleagues to contact instead.
export type FlowReply = { from: string; at: string; subject?: string; snippet?: string; mailbox?: string; auto_reply?: boolean; left?: boolean; referrals?: Array<{ email: string; name: string | null; phone: string | null }>; phone_only?: Array<{ name: string; phone: string }> };
const liveDeps: FlowDeps = {
  send: (m) => sendBiMarketingEmail(m),
  attachments: (ids) => loadAttachments(ids),
  task: (assignee, title, notes) => createTask(assignee, title, notes),
  replies: async (mailbox, since) => {
    const base = process.env.BF_SERVER_URL || "https://server.boreal.financial";
    const token = (process.env.BACKEND_SERVICE_TOKEN || process.env.BI_BACKEND_TOKEN || "").trim();
    const r = await fetch(`${base}/api/service/mail/replies?mailbox=${encodeURIComponent(mailbox)}&since=${encodeURIComponent(since.toISOString())}`,
      { headers: { "X-Backend-Token": token, "X-Silo": "BI" }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`BF-Server replies ${r.status}`);
    const j = (await r.json()) as { connected?: boolean; replies?: FlowReply[] };
    return { connected: Boolean(j.connected), replies: Array.isArray(j.replies) ? j.replies : [] };
  },
};
const REPLY_POLL_MS = 5 * 60_000;
let lastReplyPoll = 0;

/** BI_SERVER_FLOW_REPLY_STOP_v1 - a reply to the flow's reply-to mailbox stops that person's flow. */
export async function stopRepliedMembers(db: Db, deps: FlowDeps, now: Date): Promise<{ stopped: number; mailboxes: Record<string, boolean> }> {
  const out = { stopped: 0, mailboxes: {} as Record<string, boolean> };
  if (!deps.replies) return out;
  // BI_SERVER_REPLIES_FROM_MAILBOX_v1 - out-of-office replies go back to the address the email came FROM, not the reply-to,
  // so the sending mailbox is read too (and it is the only one for a flow with no reply-to).
  const fromBox = String(biSendgridFrom() ?? "").trim().toLowerCase();
  const boxes = await db.query(
    `SELECT mailbox, min(since) AS since FROM (
       SELECT lower(btrim(coalesce(nullif(btrim(f.reply_to), ''), $1))) AS mailbox, m.first_sent_at AS since
         FROM bi_flows f JOIN bi_flow_members m ON m.flow_id = f.id
        WHERE f.status = 'active' AND m.status IN ('active', 'done') AND m.first_sent_at IS NOT NULL
       UNION ALL
       SELECT $1, m.first_sent_at FROM bi_flows f JOIN bi_flow_members m ON m.flow_id = f.id
        WHERE f.status = 'active' AND m.status IN ('active', 'done') AND m.first_sent_at IS NOT NULL AND $1 <> ''
     ) x WHERE coalesce(mailbox, '') <> '' GROUP BY 1`,
    [fromBox],
  );
  for (const b of boxes.rows) {
    const since = new Date(Math.max(new Date(b.since).getTime(), now.getTime() - 14 * 86_400_000));
    let res;
    try { res = await deps.replies(b.mailbox, since); }
    catch (err) { logger.warn({ mailbox: b.mailbox, err: (err as Error)?.message }, "flow.worker.replies_failed"); continue; }
    out.mailboxes[b.mailbox] = res.connected;
    for (const rep of res.replies) {
      if (rep.auto_reply) await addReferrals(db, rep);
      // BI_SERVER_AUTO_REPLY_RULES_v1 - a help desk answering with a ticket is taken out of every flow.
      if (rep.auto_reply && !rep.left && isHelpDeskReply(rep)) {
        out.stopped += await stopAddress(db, rep.from, "help_desk", "Their address is a help desk (each email opened a ticket), so it is taken out of the email flows.");
        continue;
      }
      // An out-of-office reply is not an answer: the person is only away, so their emails carry on. A real reply, or an
      // automatic one saying they have left, stops them.
      if (rep.auto_reply && !rep.left) {
        // BI_SERVER_AUTO_REPLY_RULES_v1 - with a return date, nothing more is sent until the weekday after it.
        const back = returnDate(`${rep.subject ?? ""} ${rep.snippet ?? ""}`, now);
        if (back && back.getTime() > now.getTime() && back.getTime() < now.getTime() + 120 * 86_400_000) await pauseAddress(db, rep.from, resumeAt(back));
        continue;
      }
      const r = await db.query(
        `UPDATE bi_flow_members m SET status = 'stopped', stop_reason = 'replied', next_key = NULL, next_at = NULL, updated_at = now()
           FROM bi_flows f
          WHERE f.id = m.flow_id AND (lower(btrim(coalesce(nullif(btrim(f.reply_to), ''), $4))) = $1 OR $1 = $4)
            AND m.email = $2 AND m.status IN ('active', 'done')
            AND m.first_sent_at IS NOT NULL AND m.first_sent_at < $3::timestamptz AND coalesce(m.stop_reason, '') <> 'replied'
          RETURNING m.contact_id, f.name`,
        [b.mailbox, rep.from, rep.at, fromBox],
      );
      for (const row of r.rows) {
        out.stopped += 1;
        // BI_SERVER_ENGAGEMENT_v1 - the reply goes on the follow-up queue with what kind of reply it is.
        const kind = await recordReply(db as any, { contactId: row.contact_id, at: new Date(rep.at), subject: rep.subject ?? null, body: rep.snippet ?? null, mailbox: b.mailbox })
          .catch((err: unknown) => { logger.warn({ err: (err as Error)?.message }, "flow.worker.engagement_reply_failed"); return null; });
        // BF_SERVER_REPLY_STOP_UNSUBSCRIBE_v1 - a reply asking to stop unsubscribes them from Boreal Risk Management email
        // (this brand only; Keystone and Boreal Financial keep their own lists).
        if (kind === "unsubscribe") await unsubscribeByReply(db, rep.from, row.contact_id);
        // BI_SERVER_MAYA_BI_v1 - "wrong person, try Jane" adds Jane (named with an email address) as a contact, as an auto-reply does.
        if (kind === "wrong_person") await addReferrals(db, rep).catch((err: unknown) => { logger.warn({ err: (err as Error)?.message }, "flow.worker.wrong_person_referrals_failed"); return 0; });
        await db.query(
          `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
           VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', 'replied', $2, $3::jsonb)`,
          [row.contact_id, `Replied by email. The "${row.name}" emails have stopped for them.`, JSON.stringify({ at: rep.at })],
        ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "flow.worker.reply_activity_failed"));
      }
    }
  }
  return out;
}
/** BI_SERVER_AUTO_REPLY_RULES_v1 - stop every running flow email to one address, with a note on the contact. */
export async function stopAddress(db: Db, email: string, reason: string, note: string): Promise<number> {
  const r = await db.query(
    `UPDATE bi_flow_members SET status = 'stopped', stop_reason = $2, next_key = NULL, next_at = NULL, updated_at = now()
      WHERE lower(email) = lower($1) AND status IN ('active', 'done') RETURNING contact_id`, [email, reason]);
  const ids = [...new Set(r.rows.map((x: any) => x.contact_id).filter(Boolean))];
  for (const id of ids) {
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', $2, $3, '{}'::jsonb)`, [id, reason, note],
    ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "flow.worker.stop_note_failed"));
  }
  return r.rows.length;
}
/** BI_SERVER_AUTO_REPLY_RULES_v1 - hold someone's next flow email until they are back (never brings one forward). */
export async function pauseAddress(db: Db, email: string, until: Date): Promise<number> {
  const r = await db.query(
    `UPDATE bi_flow_members SET next_at = $2, updated_at = now()
      WHERE lower(email) = lower($1) AND status = 'active' AND next_key IS NOT NULL AND next_at < $2 RETURNING contact_id`, [email, until]);
  const ids = [...new Set(r.rows.map((x: any) => x.contact_id).filter(Boolean))];
  const when = until.toLocaleDateString("en-CA", { timeZone: "America/Regina", year: "numeric", month: "short", day: "numeric" });
  for (const id of ids) {
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', 'paused', $2, '{}'::jsonb)`,
      [id, `Out of office: their flow emails are paused until ${when}.`],
    ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "flow.worker.pause_note_failed"));
  }
  return r.rows.length;
}
/** BF_SERVER_REPLY_STOP_UNSUBSCRIBE_v1 - put the address on the Boreal Risk Management email suppression list (which
 *  every audience and flow already leaves out) and note it on the contact. */
export async function unsubscribeByReply(db: Pick<Pool, "query">, email: string, contactId: string): Promise<void> {
  try {
    const r = await db.query(
      `INSERT INTO bi_suppressions (identifier, email, channel, reason)
       SELECT $1, $1, 'email', 'unsubscribe'
        WHERE NOT EXISTS (SELECT 1 FROM bi_suppressions WHERE lower(email) = lower($1) AND channel IN ('email', 'all'))`,
      [email],
    );
    if (r.rowCount) {
      await db.query(
        `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
         VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', 'unsubscribed', $2, '{}'::jsonb)`,
        [contactId, "Replied asking us to stop, so they are unsubscribed from Boreal Risk Management emails."],
      );
    }
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, "flow.worker.reply_unsubscribe_failed");
  }
}

/** BI_SERVER_AUTO_REPLY_REFERRALS_v1 - the colleagues an auto-reply names become contacts at the same company, with the
 *  same tags, so they join the same flow on the next hourly pass. A sender who has left gets a note and is taken off
 *  outreach (they will not read it); nobody is unsubscribed. */
/** BI_SERVER_REFERRAL_PHONES_v1 - a North American number from an auto-reply ("(985) 249-7258", "504-565-3654") as
 *  +19852497258; anything else is kept only in the note. */
export function referralPhone(raw: unknown): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length === 10 && /^[2-9]/.test(d)) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1") && /^1[2-9]/.test(d)) return `+${d}`;
  return null;
}

/** BI_SERVER_REFERRAL_TAGS_v1 (Todd 2026-12-22) - a colleague named in an auto-reply gets the sender's tags, except the
 *  ones that describe how the sender's own email was found: the colleague's address was written in the reply itself. */
export function referralTags(tags: string[] | null | undefined): string[] {
  return Array.from(new Set([...(tags ?? []).filter((t) => t !== "email_pattern"), "referred by auto-reply"]));
}
export async function addReferrals(db: Db, rep: FlowReply): Promise<number> {
  const src = await db.query(
    `SELECT id, company_id, tags, country, full_name, COALESCE(outreach_excluded, false) AS excluded FROM bi_contacts WHERE lower(btrim(email)) = $1 ORDER BY created_at LIMIT 1`, [rep.from]);
  const orig = src.rows[0];
  if (!orig) return 0;
  let added = 0;
  for (const ref of (rep.referrals ?? []).slice(0, 5)) {
    const exists = await db.query(`SELECT 1 FROM bi_contacts WHERE lower(btrim(email)) = $1 OR lower(btrim(secondary_email)) = $1 LIMIT 1`, [ref.email]);
    if (exists.rowCount) continue;
    const name = ref.name || ref.email.split("@")[0]!.replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    // BI_SERVER_REPLIES_FROM_MAILBOX_v1 - the colleague may already be a contact under another address (carrie@ vs crotman@):
    // then this address becomes their second one instead of a duplicate contact.
    if (ref.name && orig.company_id) {
      const same = await db.query(
        `UPDATE bi_contacts SET secondary_email = $3, updated_at = now()
          WHERE id = (SELECT id FROM bi_contacts WHERE company_id = $1 AND lower(btrim(full_name)) = lower(btrim($2)) ORDER BY created_at LIMIT 1)
            AND coalesce(btrim(secondary_email), '') = '' RETURNING id`,
        [orig.company_id, ref.name, ref.email],
      );
      if (same.rowCount) continue;
      const named = await db.query(`SELECT 1 FROM bi_contacts WHERE company_id = $1 AND lower(btrim(full_name)) = lower(btrim($2)) LIMIT 1`, [orig.company_id, ref.name]);
      if (named.rowCount) continue;
    }
    const parts = name.split(/\s+/);
    const tags = referralTags(orig.tags);
    const ins = await db.query(
      `INSERT INTO bi_contacts (full_name, first_name, last_name, email, phone_e164, company_id, tags, country, notes, source_first, outreach_status, outreach_updated_at)
       VALUES ($1, $2, $3, $4, $9, $5, $6::text[], $7, $8, 'auto-reply referral', 'cold', now()) RETURNING id`,
      [name, parts[0] ?? null, parts.slice(1).join(" ") || null, ref.email, orig.company_id, tags, orig.country,
        `Named in ${orig.full_name ?? rep.from}'s automatic reply${ref.phone ? ` (phone given: ${ref.phone})` : ""}.`, referralPhone(ref.phone)],
    );
    added += ins.rowCount ?? 0;
  }
  // BI_SERVER_AUTO_REPLY_PHONE_ONLY_v1 (Todd 2026-12-17) - a colleague named with only a phone number ("please contact
  // Lina Roberge 514-286-4555") becomes a contact to call: no email, so no flow emails, but on the company with the phone.
  for (const ref of (rep.phone_only ?? []).slice(0, 3)) {
    const name = String(ref.name ?? "").trim();
    const phone = referralPhone(ref.phone);
    if (!name || !phone) continue;
    const exists = await db.query(
      `SELECT 1 FROM bi_contacts WHERE phone_e164 = $1 OR (company_id IS NOT DISTINCT FROM $2 AND lower(btrim(full_name)) = lower($3))
          -- BI_SERVER_REFERRAL_DEDUPE_v1 - "Kim Harford" is the same person as kimberlyharford@ named in a colleague's reply.
          OR ($2::uuid IS NOT NULL AND company_id = $2 AND $4 <> '' AND length($5) >= 2
              AND (lower(btrim(last_name)) = $4 AND lower(btrim(first_name)) LIKE $5 || '%'
                   OR split_part(lower(btrim(email)), '@', 1) LIKE $5 || '%' || $4))
          LIMIT 1`,
      [phone, orig.company_id, name, (name.split(/\s+/).slice(1).join("") || "").toLowerCase().replace(/[^a-z]/g, ""), (name.split(/\s+/)[0] || "").toLowerCase().replace(/[^a-z]/g, "")]);
    if (exists.rowCount) continue;
    const parts = name.split(/\s+/);
    const tags = referralTags(orig.tags);
    const ins = await db.query(
      `INSERT INTO bi_contacts (full_name, first_name, last_name, phone_e164, company_id, tags, country, notes, source_first, outreach_status, outreach_updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8, 'auto-reply referral', 'cold', now()) RETURNING id`,
      [name, parts[0] ?? null, parts.slice(1).join(" ") || null, phone, orig.company_id, tags, orig.country,
        `Named in ${orig.full_name ?? rep.from}'s automatic reply with a phone number only (${ref.phone}). Call to introduce PGI.`]);
    added += ins.rowCount ?? 0;
  }
  if (rep.left && orig.excluded && !added) return 0; // already noted on an earlier pass
  const note = rep.left
    ? `Automatic reply says they have left${added ? `; added ${added} colleague(s) it named` : ""}. Taken off outreach.`
    : added ? `Automatic reply named ${added} colleague(s); they were added as contacts.` : null;
  if (rep.left) await db.query(`UPDATE bi_contacts SET outreach_excluded = TRUE, outreach_updated_at = now() WHERE id = $1`, [orig.id]);
  if (note) {
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', 'auto_reply', $2, $3::jsonb)`,
      [orig.id, note, JSON.stringify({ at: rep.at, referrals: rep.referrals ?? [] })],
    ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "flow.worker.referral_note_failed"));
  }
  return added;
}
const LOCK_KEY = 772_031_951; // any fixed number; only this worker uses it
const MAX_FAILURES = 3;
const SENDS_PER_TICK = 60;
/** People who have had their last email still move up on an open or click for this long. */
const LISTEN_DAYS = 30;

type MemberRow = {
  id: string; flow_id: string; contact_id: string; email: string; status: string; track: Track; sent_keys: string[];
  last_sent_at: Date | null; next_key: string | null;
};

/** Opens and clicks that arrived since each person was last looked at. */
export async function ingestEvents(db: Db): Promise<{ opened: number; clicked: number }> {
  const r = await db.query(
    `SELECT m.id, m.flow_id, m.contact_id, m.email, m.status, m.track, m.sent_keys, m.last_sent_at, m.next_key,
            ev.event_type, ev.created_at AS ev_at, ev.detail, ev.job_id
       FROM bi_marketing_send_events ev
       JOIN bi_flow_members m ON m.contact_id::text = ev.contact_id AND ev.job_id LIKE 'flow:' || m.flow_id::text || ':%'
      WHERE ev.event_type IN ('open', 'click') AND ev.created_at > m.events_seen_at
        AND m.track <> 'clicked'
        AND (m.status = 'active' OR (m.status = 'done' AND m.last_sent_at > now() - interval '${LISTEN_DAYS} days'))
      ORDER BY ev.created_at
      LIMIT 1000`,
  );
  const state = new Map<string, MemberRow>();
  const clicksBy = new Map<string, Click[]>();
  const urlOf = (detail: unknown): string => { try { return String(JSON.parse(String(detail ?? "{}"))?.url ?? ""); } catch { return ""; } };
  for (const row of r.rows) {
    if (row.event_type === "click") {
      const list = clicksBy.get(row.id) ?? [];
      list.push({ at: new Date(row.ev_at), url: urlOf(row.detail) });
      clicksBy.set(row.id, list);
    }
  }
  let opened = 0;
  let clicked = 0;
  for (const row of r.rows) {
    if (!parseFlowJobId(row.job_id)) continue;
    const m: MemberRow = state.get(row.id) ?? { ...row, sent_keys: row.sent_keys ?? [], last_sent_at: row.last_sent_at ? new Date(row.last_sent_at) : null };
    state.set(row.id, m);
    const at = new Date(row.ev_at);
    const cur = { track: m.track, sentKeys: m.sent_keys, lastSentAt: m.last_sent_at };
    const change = row.event_type === "click"
      ? onClick(cur, { at, url: urlOf(row.detail) }, clicksBy.get(row.id) ?? [])
      : onOpen(cur, at);
    if (!change) {
      await db.query(`UPDATE bi_flow_members SET events_seen_at = GREATEST(events_seen_at, $2) WHERE id = $1`, [m.id, at]);
      continue;
    }
    const isClick = change.track === "clicked";
    await db.query(
      `UPDATE bi_flow_members
          SET track = $2, events_seen_at = GREATEST(events_seen_at, $3), updated_at = now(),
              opened_at = COALESCE(opened_at, $3), clicked_at = CASE WHEN $4 THEN COALESCE(clicked_at, $3) ELSE clicked_at END,
              next_key = COALESCE($5, next_key), next_at = COALESCE($6, next_at), status = CASE WHEN $5::text IS NULL THEN status ELSE 'active' END
        WHERE id = $1`,
      [m.id, change.track, at, isClick, change.next?.key ?? null, change.next?.at ?? null],
    );
    m.track = change.track;
    if (isClick) clicked += 1; else opened += 1;
  }
  return { opened, clicked };
}

/** One call task per person who really clicked, for the flow's owner. */
export async function createCallTasks(db: Db, deps: FlowDeps): Promise<number> {
  const r = await db.query(
    `UPDATE bi_flow_members m SET task_created_at = now()
       FROM bi_flows f, bi_contacts c
      WHERE m.flow_id = f.id AND c.id = m.contact_id AND m.track = 'clicked' AND m.task_created_at IS NULL AND m.failures < ${MAX_FAILURES}
      RETURNING m.id, m.contact_id, f.name AS flow_name, f.owner_user_id, c.full_name, c.organization_name, c.email, c.phone_e164`,
  );
  let made = 0;
  for (const row of r.rows) {
    const who = [row.full_name, row.organization_name].filter(Boolean).join(", ");
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', 'clicked', $2, $3::jsonb)`,
      [row.contact_id, `Clicked a link in the "${row.flow_name}" emails. Call them.`, JSON.stringify({ flow_member_id: row.id })],
    ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message, memberId: row.id }, "flow.worker.click_activity_failed"));
    if (!row.owner_user_id) { logger.warn({ memberId: row.id }, "flow.worker.no_owner_for_call_task"); continue; }
    const res = await deps.task(String(row.owner_user_id), `Call ${who || "a contact"} - clicked the ${row.flow_name} email`,
      `They clicked a link in the "${row.flow_name}" emails and have been sent the booking link.${row.phone_e164 ? ` Phone: ${row.phone_e164}.` : ""} Open the contact in Insurance > CRM.`);
    if (res.ok) { made += 1; continue; }
    logger.warn({ memberId: row.id, error: res.error }, "flow.worker.call_task_failed");
    await db.query(`UPDATE bi_flow_members SET task_created_at = NULL, failures = failures + 1 WHERE id = $1`, [row.id]);
  }
  return made;
}

/** Start today's share of the people still waiting, per flow. */
export async function startNewPeople(db: Db, now: Date): Promise<number> {
  const flows = await db.query(`SELECT id, daily_new, started_at FROM bi_flows WHERE status = 'active'`);
  let started = 0;
  for (const f of flows.rows) {
    const cap = dailyNewCap(Number(f.daily_new), f.started_at ? new Date(f.started_at) : null, now);
    const used = await db.query(
      `SELECT count(*)::int AS n FROM bi_flow_members
        WHERE flow_id = $1 AND status <> 'queued'
          AND (COALESCE(first_sent_at, updated_at) AT TIME ZONE 'America/Regina')::date = ($2::timestamptz AT TIME ZONE 'America/Regina')::date
          AND (first_sent_at IS NOT NULL OR next_key = 'e1')`,
      [f.id, now],
    );
    const room = cap - Number(used.rows[0]?.n ?? 0);
    if (room <= 0) continue;
    const r = await db.query(
      `UPDATE bi_flow_members SET status = 'active', next_key = 'e1', next_at = $2, events_seen_at = $2, updated_at = $2
        WHERE id IN (SELECT id FROM bi_flow_members WHERE flow_id = $1 AND status = 'queued' ORDER BY created_at, id LIMIT $3)`,
      [f.id, now, room],
    );
    started += r.rowCount ?? 0;
  }
  return started;
}

async function suppressed(db: Db, contactId: string, email: string): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM bi_suppressions
      WHERE (contact_id::text = $1 OR lower(email) = lower($2) OR lower(identifier) = lower($2)) AND channel IN ('all', 'email') LIMIT 1`,
    [contactId, email],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Send every email that is due, inside sending hours. */
export async function sendDue(db: Db, deps: FlowDeps, now: Date): Promise<{ sent: number; failed: number; stopped: number }> {
  const out = { sent: 0, failed: 0, stopped: 0 };
  if (!isSendableAt(now, FLOW_WINDOW)) return out;
  const due = await db.query(
    `SELECT m.id, m.flow_id, m.contact_id, m.email, m.track, m.next_key, m.failures, m.round,
            f.name AS flow_name, f.emails, f.from_name, f.reply_to, f.link_url, f.booking_url,
            c.first_name, c.full_name, c.organization_name, c.email AS contact_email, c.secondary_email, c.tags AS contact_tags
       FROM bi_flow_members m
       JOIN bi_flows f ON f.id = m.flow_id AND f.status = 'active'
       LEFT JOIN bi_contacts c ON c.id = m.contact_id
      WHERE m.status = 'active' AND m.next_key IS NOT NULL AND m.next_at <= $1
      ORDER BY m.next_at LIMIT ${SENDS_PER_TICK}`,
    [now],
  );
  const stop = async (id: string, reason: string) => {
    out.stopped += 1;
    await db.query(`UPDATE bi_flow_members SET status = 'stopped', stop_reason = $2, next_key = NULL, next_at = NULL, updated_at = now() WHERE id = $1`, [id, reason]);
  };
  for (const row of due.rows) {
    const key = row.next_key as string;
    // BI_SERVER_FLOW_SECOND_ADDRESS_v1 - the second round goes to the address it was started on.
    const round = Number(row.round ?? 1);
    const to = String((round >= 2 ? row.email : row.contact_email) ?? "").trim();
    if (!to || !to.includes("@")) { await stop(row.id, "no_email"); continue; }
    // BI_SERVER_AUTO_REPLY_RULES_v1 - shared inboxes (lending@, info@ ...) stay in the CRM but get no flow emails.
    if (isRoleAddress(to)) { await stop(row.id, "shared_inbox"); continue; }
    // BI_SERVER_REP_STAGES_v1 - a rep took this person over: Boreal stops writing to them.
    if (Array.isArray(row.contact_tags) && row.contact_tags.includes("rep_managed")) { await stop(row.id, "rep_managed"); continue; }
    if (await suppressed(db, row.contact_id, to)) { await stop(row.id, "unsubscribed_or_bounced"); continue; }
    const content = isFlowKey(key) ? (row.emails ?? {})[key] : null;
    if (!content?.subject || !content?.body) { await stop(row.id, "no_email_wording"); continue; }
    const full = String(row.full_name ?? "").trim();
    const merge = {
      first_name: greetingName(row.first_name, full, row.organization_name), // BI_SERVER_PERSON_NAMES_v1 - never "Hi Dir." or "Hi (general"
      full_name: full, name: full, company: String(row.organization_name ?? "").trim() || "your firm",
      link: withSignupToken(String(row.link_url ?? ""), String(row.contact_id)), booking_link: String(row.booking_url ?? ""), email: to,
      intake_link: intakeUrl(String(row.contact_id)), // BI_SERVER_PGI_REGISTER_v1 - {{intake_link}}: the partner intake, made out to this person
      pack_link: packUrl(String(row.contact_id), null, "em"), // BI_SERVER_PGI_PACK_v1 - {{pack_link}}: their tracked PGI pack
    };
    // BI_SERVER_MAYA_BI_v1 - {{opening_line}}: a researched first line for this person (blank when there is nothing real to say).
    if (/{{\s*opening_line\s*}}/i.test(String(content.body))) {
      const { openingLine } = await import("../services/mayaBi");
      (merge as Record<string, string>).opening_line = await openingLine(db as any, String(row.contact_id));
    }
    const fromName = String(row.from_name ?? "").trim() || "Boreal Risk Management";
    const html = withFooter(mergeFields(String(content.body), merge), fromName);
    try {
      const files = Array.isArray(content.attachments) && content.attachments.length && deps.attachments ? await deps.attachments(content.attachments) : [];
      await deps.send({
        to, subject: mergeFields(String(content.subject), merge), html, text: htmlToText(html), fromName,
        ...(files.length ? { attachments: files } : {}),
        replyTo: String(row.reply_to ?? "").trim() || undefined,
        customArgs: { job_id: flowJobId(row.flow_id, key as FlowKey), contact_id: String(row.contact_id) },
      });
    } catch (err) {
      out.failed += 1;
      logger.warn({ memberId: row.id, key, err: (err as Error)?.message }, "flow.worker.send_failed");
      if (Number(row.failures) + 1 >= MAX_FAILURES) await stop(row.id, "send_failed");
      else await db.query(`UPDATE bi_flow_members SET failures = failures + 1, next_at = $2 WHERE id = $1`, [row.id, new Date(now.getTime() + 15 * 60_000)]);
      continue;
    }
    const next = nextAfterSend(key as FlowKey, row.track as Track, now);
    await db.query(
      `UPDATE bi_flow_members
          SET sent_keys = array_append(sent_keys, $2), last_sent_at = $3, first_sent_at = COALESCE(first_sent_at, $3), failures = 0,
              next_key = $4, next_at = $5, status = CASE WHEN $4::text IS NULL THEN 'done' ELSE 'active' END, updated_at = $3
        WHERE id = $1`,
      [row.id, key, now, next?.key ?? null, next?.at ?? null],
    );
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'email', 'sent', $2, $3::jsonb)`,
      [row.contact_id, `${row.flow_name}: ${mergeFields(String(content.subject), merge)}`.slice(0, 1000), JSON.stringify({ flow_id: row.flow_id, key })],
    ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message, memberId: row.id }, "flow.worker.activity_failed"));
    await db.query(
      `UPDATE bi_contacts SET outreach_status = 'contacted', outreach_updated_at = NOW()
        WHERE id = $1 AND COALESCE(outreach_status, 'new') IN ('new', 'cold', 'attempting', 'voicemail')`,
      [row.contact_id],
    ).catch(() => undefined);
    out.sent += 1;
    if (!next && endsFirstRoundUnopened(key as FlowKey, row.track as Track, round)) await startSecondRound(db, row, to, now);
  }
  return out;
}

/** BI_SERVER_FLOW_SECOND_ADDRESS_v1 - four weeks with no open on the first address: if the contact has a different second
 *  address (not already in this flow), the flow starts again at "e1" on it, a week after the last email. Once only;
 *  unsubscribes and bounces are still checked at each send. */
export async function startSecondRound(db: Db, row: { id: string; flow_id: string; contact_id: string; flow_name?: string; secondary_email?: string | null }, firstAddress: string, now: Date): Promise<boolean> {
  const second = String(row.secondary_email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(second) || second === firstAddress.trim().toLowerCase()) return false;
  const taken = await db.query(`SELECT 1 FROM bi_flow_members WHERE flow_id = $1 AND lower(email) = $2 AND id <> $3 LIMIT 1`, [row.flow_id, second, row.id]);
  if (taken.rowCount) return false;
  await db.query(
    `UPDATE bi_flow_members
        SET round = 2, email = $2, prior_keys = prior_keys || sent_keys, sent_keys = ARRAY[]::text[], track = 'none',
            next_key = 'e1', next_at = $3, status = 'active', updated_at = $4
      WHERE id = $1 AND round < 2`,
    [row.id, second, secondAddressStartAt(now), now],
  );
  await db.query(
    `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
     VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', 'second_address', $2, $3::jsonb)`,
    [row.contact_id, `No opens on ${firstAddress} after four weeks. The "${row.flow_name ?? "email"}" flow starts again at ${second}.`, JSON.stringify({ flow_id: row.flow_id })],
  ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message, memberId: row.id }, "flow.worker.activity_failed"));
  return true;
}

/** BI_SERVER_RESTART_AWAY_v1 - before out-of-office replies stopped being treated as answers (2026-11-25), some people's
 *  emails were stopped by one. Once: read the replies again and put anyone stopped only by an out-of-office back where
 *  they were (the next email in their path, or done if they had had them all). */
export async function restartAwayMembers(db: Db, deps: FlowDeps, now: Date): Promise<number> {
  if (!deps.replies) return 0;
  // BI_SERVER_RESTART_AWAY_DAILY_v1 (Todd 2026-11-30) - once a day, not once ever: when auto-reply detection gets better
  // (help-desk acknowledgements, out-of-office openings), anyone a missed one stopped is put back the next day.
  const job = `restart_away_${now.toISOString().slice(0, 10)}`;
  const claim = await db.query(`INSERT INTO bi_one_time_jobs (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING name`, [job]);
  if (!claim.rowCount) return 0;
  const fromBox = String(biSendgridFrom() ?? "").trim().toLowerCase();
  const boxes = await db.query(
    `SELECT DISTINCT lower(btrim(coalesce(nullif(btrim(f.reply_to), ''), $1))) AS mailbox FROM bi_flows f WHERE f.status = 'active'
     UNION SELECT $1 WHERE $1 <> ''`, [fromBox]);
  const away = new Set<string>();
  const answered = new Set<string>();
  for (const b of boxes.rows as Array<{ mailbox: string }>) {
    if (!b.mailbox) continue;
    try {
      const res = await deps.replies(b.mailbox, new Date(now.getTime() - 14 * 86_400_000));
      for (const rep of res.replies) {
        const who = String(rep.from).toLowerCase();
        if (rep.auto_reply && !rep.left) away.add(who); else answered.add(who);
      }
    } catch (err) {
      logger.warn({ mailbox: b.mailbox, err: (err as Error)?.message }, "flow.worker.restart_away_read_failed");
    }
  }
  // Someone who also wrote a real reply (or whose auto-reply says they left) stays stopped.
  for (const who of answered) away.delete(who);
  let restarted = 0;
  for (const email of away) {
    const rows = await db.query(
      `SELECT id, contact_id, track, sent_keys, last_sent_at FROM bi_flow_members WHERE lower(email) = $1 AND status = 'stopped' AND stop_reason = 'replied'`, [email]);
    for (const m of rows.rows as Array<{ id: string; contact_id: string; track: Track; sent_keys: string[]; last_sent_at: Date | null }>) {
      const last = (m.sent_keys ?? []).at(-1);
      const next = last && isFlowKey(last) && m.last_sent_at ? nextAfterSend(last, m.track, new Date(m.last_sent_at)) : null;
      const at = next ? new Date(Math.max(next.at.getTime(), now.getTime())) : null;
      await db.query(
        `UPDATE bi_flow_members SET status = $2, stop_reason = NULL, next_key = $3, next_at = $4, updated_at = now() WHERE id = $1`,
        [m.id, next ? "active" : "done", next?.key ?? null, at],
      );
      await db.query(
        `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
         VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'note', 'restarted', $2, '{}'::jsonb)`,
        [m.contact_id, "Their emails were stopped by an out-of-office reply; they carry on where they left off."],
      ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message }, "flow.worker.restart_note_failed"));
      restarted += 1;
    }
  }
  await db.query(`UPDATE bi_one_time_jobs SET done_at = now(), result = $1::jsonb WHERE name = $2`, [JSON.stringify({ away: away.size, restarted }), job]);
  logger.info({ away: away.size, restarted }, "flow.worker.restart_away_done");
  return restarted;
}

// BI_SERVER_FLOW_CATCH_UP_v1 (Todd 2026-12-10) - a flow can carry a one-time catch-up email (emails.x1, with "before":
// the moment it was set). While the flow is running, it goes once to everyone who had the first email before then and
// has not stopped (replied, unsubscribed, bounced) - for example PGicover's PDFs for people who got the first email
// before the PDFs were attached. New people get the first email with the attachments instead, so they are left out.
const CATCH_UP_PER_TICK = 40;
export async function sendCatchUp(db: Db, deps: FlowDeps, now: Date): Promise<{ catch_up_sent: number; catch_up_failed: number }> {
  const out = { catch_up_sent: 0, catch_up_failed: 0 };
  if (!isSendableAt(now, FLOW_WINDOW)) return out;
  const due = await db.query(
    `SELECT m.id, m.flow_id, m.contact_id, m.email, m.round, f.name AS flow_name, f.emails->'x1' AS x1, f.from_name, f.reply_to,
            f.link_url, f.booking_url, c.first_name, c.full_name, c.organization_name, c.email AS contact_email, c.tags AS contact_tags
       FROM bi_flow_members m
       JOIN bi_flows f ON f.id = m.flow_id AND f.status = 'active' AND f.emails ? 'x1'
       LEFT JOIN bi_contacts c ON c.id = m.contact_id
      WHERE m.status IN ('active', 'done') AND m.first_sent_at IS NOT NULL
        AND m.first_sent_at < COALESCE(NULLIF(f.emails->'x1'->>'before', '')::timestamptz, now())
        AND NOT EXISTS (SELECT 1 FROM bi_flow_catch_up_sends s WHERE s.member_id = m.id)
      ORDER BY m.first_sent_at LIMIT ${CATCH_UP_PER_TICK}`,
  );
  for (const row of due.rows) {
    const x1 = row.x1 ?? {};
    const claim = await db.query(`INSERT INTO bi_flow_catch_up_sends (member_id, flow_id) VALUES ($1, $2) ON CONFLICT (member_id) DO NOTHING RETURNING member_id`, [row.id, row.flow_id]);
    if (!claim.rowCount) continue;
    const done = (result: string, sent = false) => db.query(`UPDATE bi_flow_catch_up_sends SET result = $2, sent_at = CASE WHEN $3::boolean THEN now() ELSE sent_at END WHERE member_id = $1`, [row.id, result, sent]);
    const to = String((Number(row.round ?? 1) >= 2 ? row.email : row.contact_email) ?? row.email ?? "").trim();
    if (!x1.subject || !x1.body) { await done("no_wording"); continue; }
    if (!to.includes("@")) { await done("no_email"); continue; }
    if (Array.isArray(row.contact_tags) && row.contact_tags.includes("rep_managed")) { await done("rep_managed"); continue; } // BI_SERVER_REP_STAGES_v1
    if (await suppressed(db, row.contact_id, to)) { await done("unsubscribed_or_bounced"); continue; }
    const full = String(row.full_name ?? "").trim();
    const merge = {
      first_name: greetingName(row.first_name, full, row.organization_name), full_name: full, name: full,
      company: String(row.organization_name ?? "").trim() || "your firm",
      link: withSignupToken(String(row.link_url ?? ""), String(row.contact_id)), booking_link: String(row.booking_url ?? ""), email: to,
      intake_link: intakeUrl(String(row.contact_id)),
      pack_link: packUrl(String(row.contact_id), null, "em"), // BI_SERVER_PGI_PACK_v1
    };
    const fromName = String(row.from_name ?? "").trim() || "Boreal Risk Management";
    const html = withFooter(mergeFields(String(x1.body), merge), fromName);
    try {
      const files = Array.isArray(x1.attachments) && x1.attachments.length && deps.attachments ? await deps.attachments(x1.attachments) : [];
      await deps.send({
        to, subject: mergeFields(String(x1.subject), merge), html, text: htmlToText(html), fromName,
        ...(files.length ? { attachments: files } : {}),
        replyTo: String(row.reply_to ?? "").trim() || undefined,
        customArgs: { job_id: `flow:${row.flow_id}:x1`, contact_id: String(row.contact_id) },
      });
    } catch (err) {
      out.catch_up_failed += 1;
      logger.warn({ memberId: row.id, err: (err as Error)?.message }, "flow.worker.catch_up_failed");
      await done("send_failed");
      continue;
    }
    await done("sent", true);
    await db.query(
      `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1, NULL, 'Email flow', 'email', 'sent', $2, $3::jsonb)`,
      [row.contact_id, `${row.flow_name}: ${mergeFields(String(x1.subject), merge)}`.slice(0, 1000), JSON.stringify({ flow_id: row.flow_id, key: "x1" })],
    ).catch((err: unknown) => logger.warn({ err: (err as Error)?.message, memberId: row.id }, "flow.worker.activity_failed"));
    out.catch_up_sent += 1;
  }
  return out;
}

export async function runFlowTick(db: Db, deps: FlowDeps, now = new Date(), pollReplies = true): Promise<Record<string, number>> {
  if (pgiMarketingHeld()) return { held: 1 }; // BI_SERVER_PGI_MARKETING_HOLD_v1
  const replied = pollReplies ? (await stopRepliedMembers(db, deps, now)).stopped : 0;
  if (pollReplies) await restartAwayMembers(db, deps, now).catch((err) => logger.warn({ err: (err as Error)?.message }, "flow.worker.restart_away_failed"));
  const events = await ingestEvents(db);
  const tasks = await createCallTasks(db, deps);
  // BI_SERVER_FLOWS_AUTO_ADD_v1 - new people who match a running flow join it by themselves, every 15 minutes.
  const audienceDue = pollReplies && now.getTime() - lastAudienceAdd >= AUDIENCE_ADD_MS;
  const joined = audienceDue ? await addRunningAudiences(db) : 0;
  // BI_SERVER_PGI_REGISTER_v1 - firms that really engaged go on the PGI register (their date is frozen then).
  const registered = audienceDue ? await syncRegister(db as any).catch((err) => { logger.warn({ err: (err as Error)?.message }, "flow.worker.register_failed"); return 0; }) : 0;
  if (audienceDue) lastAudienceAdd = now.getTime();
  const started = await startNewPeople(db, now);
  const sends = await sendDue(db, deps, now);
  const catchUp = await sendCatchUp(db, deps, now).catch((err) => { logger.warn({ err: (err as Error)?.message }, "flow.worker.catch_up_tick_failed"); return { catch_up_sent: 0, catch_up_failed: 0 }; });
  return { replied, ...events, tasks, joined, registered, started, ...sends, ...catchUp };
}

const AUDIENCE_ADD_MS = 15 * 60_000; // BI_SERVER_FLOWS_TAGS_ARE_ENOUGH_v1 - every 15 minutes (was hourly)
let lastAudienceAdd = 0;
let timer: NodeJS.Timeout | null = null;
let busy = false;
async function tick(pool: Pool): Promise<void> {
  if (busy) return;
  busy = true;
  let client: PoolClient | null = null;
  try {
    const any = await pool.query(`SELECT 1 FROM bi_flows WHERE status = 'active' LIMIT 1`);
    if (!any.rowCount) return;
    client = await pool.connect();
    const lock = await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_KEY]);
    if (!lock.rows[0]?.ok) return;
    try {
      const poll = Date.now() - lastReplyPoll >= REPLY_POLL_MS;
      if (poll) lastReplyPoll = Date.now();
      const result = await runFlowTick(client, liveDeps, new Date(), poll);
      if (Object.values(result).some((n) => n > 0)) logger.info(result, "flow.worker.tick");
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_KEY]).catch(() => undefined);
    }
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, "flow.worker.tick_failed");
  } finally {
    client?.release();
    busy = false;
  }
}
export function startFlowWorker(pool: Pool = defaultPool as unknown as Pool): void {
  if (timer) return;
  if (!sendgridConfigured()) logger.warn("flow.worker: SendGrid is not configured; flows will not send");
  timer = setInterval(() => { void tick(pool); }, 60_000);
  timer.unref();
}

// BI_SERVER_QUICK_PARTNER_SIGNUP_v1 - our own pages pass ?t= on to the partner sign-up, so a reader who clicks through
// finds the form filled in and the sign-up is credited to them. Other sites' links are left alone.
export function withSignupToken(url: string, contactId: string): string {
  if (!url || !contactId) return url;
  try {
    const u = new URL(url);
    if (!/(^|\.)boreal\.insure$/i.test(u.hostname) || u.searchParams.has("t")) return url;
    u.searchParams.set("t", intakeToken(contactId));
    return u.toString();
  } catch { return url; }
}
