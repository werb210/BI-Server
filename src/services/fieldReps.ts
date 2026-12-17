// BI_SERVER_FIELD_REPS_v1 - outside reps who collect contacts at events (a business card scan, a typed email or mobile,
// or someone using the rep's QR code). Every contact is logged against the rep and tagged in the CRM so the rep gets
// credit when that contact sends deals. A new contact is emailed the information page; if that email is not opened
// within 72 hours and we have a mobile number, one text follows.
import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { getJwtSecret } from "../platform/jwtSecret";
import { logger } from "../platform/logger";
import { pgiMarketingHeld } from "../lib/pgiMarketingHold";
import { normalizeE164 } from "../util/phoneE164";

export type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

export const SITE = () => (process.env.BI_WEBSITE_URL ?? "https://www.boreal.insure").replace(/\/+$/, "");
export const API = () => (process.env.BI_PUBLIC_API_URL ?? process.env.BI_SERVER_PUBLIC_URL ?? "https://bi-server-cse0apamgkheb9d5.canadacentral-01.azurewebsites.net").replace(/\/+$/, "");
export const BOOK_URL = "https://www.boreal.financial/book-pgi";
export const SMS_AFTER_HOURS = 72;
export const MAX_PIN_TRIES = 5;
export const PIN_LOCK_MINUTES = 15;

// ------------------------------------------------------------------ codes, PINs, tokens
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i
export function newRepCode(): string {
  let s = "";
  for (let i = 0; i < 6; i += 1) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}
export const validRepCode = (raw: unknown): string | null => {
  const s = String(raw ?? "").trim().toLowerCase();
  return /^[a-z0-9]{4,12}$/.test(s) ? s : null;
};
export function newPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}
export function hashPin(pin: string, salt = randomBytes(16).toString("hex")): string {
  return `${salt}:${scryptSync(pin, salt, 32).toString("hex")}`;
}
export function pinMatches(pin: string, stored: string): boolean {
  const [salt, hex] = String(stored).split(":");
  if (!salt || !hex) return false;
  const a = scryptSync(String(pin), salt, 32), b = Buffer.from(hex, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
// BI_SERVER_REP_CODE_LOGIN_v1 - sign-in codes: 6 digits, 10 minutes, 5 tries.
export const LOGIN_CODE_MINUTES = 10;
export const LOGIN_CODE_TRIES = 5;
export const REP_SIGN_IN_URL = () => `${SITE()}/rep`;
export function loginCodeMessage(rep: { full_name: string }, code: string): { subject: string; text: string; html: string; sms: string } {
  const first = rep.full_name.split(" ")[0] || rep.full_name;
  const text = `Hi ${first},\n\nYour Boreal sign-in code is ${code}. It works for ${LOGIN_CODE_MINUTES} minutes.\n\nIf you did not ask for it, you can ignore this email.`;
  return {
    subject: `Your Boreal sign-in code: ${code}`,
    text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#0b1f3a"><p>Hi ${first},</p><p>Your Boreal sign-in code is</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p><p>It works for ${LOGIN_CODE_MINUTES} minutes. If you did not ask for it, you can ignore this email.</p></div>`,
    sms: `Boreal Risk Management: your sign-in code is ${code}. It works for ${LOGIN_CODE_MINUTES} minutes.`,
  };
}
export function signInLinkMessage(rep: { full_name: string }): { subject: string; text: string; html: string; sms: string } {
  const first = rep.full_name.split(" ")[0] || rep.full_name, url = REP_SIGN_IN_URL();
  const text = `Hi ${first},\n\nYour Boreal contact page is at ${url}\n\nSign in with your mobile number or this email address; we send you a 6-digit code each time. Add the banks, lenders and people you are working with and keep their stage up to date there.`;
  return {
    subject: "Your Boreal contact page",
    text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#0b1f3a"><p>Hi ${first},</p><p>Your Boreal contact page is at <a href="${url}">${url}</a></p><p>Sign in with your mobile number or this email address; we send you a 6-digit code each time. Add the banks, lenders and people you are working with and keep their stage up to date there.</p></div>`,
    sms: `Boreal Risk Management: your contact page is ${url} - sign in with this mobile number and we text you a code.`,
  };
}

export const newTrackToken = (): string => randomBytes(18).toString("base64url");

const AUD = "bi-field-rep";
/** A rep stays signed in on their phone for this long, so the PIN is asked for once per event, not once per day. */
export const REP_SIGN_IN_DAYS = 30;
/** A new PIN can be sent to a rep at most this often. */
export const PIN_RESEND_MINUTES = 10;
export function pinMessage(rep: { full_name: string; code: string }, pin: string): { subject: string; text: string; html: string; sms: string } {
  const url = repPageUrl(rep.code);
  const first = rep.full_name.split(" ")[0] || rep.full_name;
  const text = `Hi ${first},\n\nYour new PIN is ${pin}\n\nYour page: ${url}\n\nYour old PIN no longer works. If you did not ask for this, you can ignore it; nobody can open your page without this PIN.`;
  return {
    subject: "Your new PIN",
    text,
    html: `<p>Hi ${esc(first)},</p><p>Your new PIN is <strong style="font-size:20px;letter-spacing:2px">${pin}</strong></p><p>Your page: <a href="${url}">${url}</a></p><p>Your old PIN no longer works. If you did not ask for this, you can ignore it; nobody can open your page without this PIN.</p>`,
    sms: `Your new PIN is ${pin}. Your page: ${url}`,
  };
}
export function signRepToken(repId: string, seconds: number = REP_SIGN_IN_DAYS * 24 * 60 * 60): string {
  return jwt.sign({ kind: "field_rep", rep_id: repId }, getJwtSecret(), { expiresIn: seconds, audience: AUD });
}
export function readRepToken(token: string): string | null {
  try {
    const c = jwt.verify(token, getJwtSecret(), { audience: AUD, algorithms: ["HS256"] }) as { kind?: string; rep_id?: string };
    return c.kind === "field_rep" && c.rep_id ? String(c.rep_id) : null;
  } catch { return null; }
}

// ------------------------------------------------------------------ links
export const repPageUrl = (code: string) => `${SITE()}/rep/${encodeURIComponent(code)}`;
/** What the rep's QR code opens: the public information page, credited to the rep. */
// BI_SERVER_FIELD_AUDIENCE_v1 - lenders and brokers each have their own information page.
export type Audience = "lender" | "broker" | "other";
// BI_SERVER_REP_STAGES_v1 - "other" (a law firm, an adviser): tracked for the rep, never a lender, never on the register.
export const audienceOf = (raw: unknown): Audience | null => (raw === "lender" || raw === "broker" || raw === "other" ? raw : null);

// BI_SERVER_REP_STAGES_v1 (Todd 2026-12-13) - where the rep says a contact is. Order matters: later is further along.
export const REP_STAGES = [
  ["contacted", "Contacted"], ["following_up", "Following up"], ["meeting_booked", "Meeting booked"], ["meeting_held", "Meeting held"],
  ["intake_sent", "Partner intake sent"], ["signed_up", "Partner signed up"], ["not_interested", "Not interested"],
] as const;
export type RepStage = (typeof REP_STAGES)[number][0];
export const repStageOf = (raw: unknown): RepStage | null => (REP_STAGES.some(([k]) => k === raw) ? (raw as RepStage) : null);
export const repStageLabel = (k: string | null | undefined): string | null => REP_STAGES.find(([x]) => x === k)?.[1] ?? null;
export const repStageRank = (k: string | null | undefined): number => (k === "not_interested" ? -1 : REP_STAGES.findIndex(([x]) => x === k));
/** Lender page, broker page, or (when we do not know) the page where the visitor says which they are. */
export const audiencePath = (a?: Audience | null) => (a === "broker" ? "/us-brokers" : a === "lender" ? "/us-lenders" : "/us");
// BI_SERVER_US_LENDER_LINK_HOW_v1 - lender links land on "How to become a partner".
const howFor = (a?: Audience | null) => (a === "lender" ? "#how" : "");
export const repShareUrl = (code: string, a?: Audience | null) => `${SITE()}${audiencePath(a)}?rep=${encodeURIComponent(code)}${howFor(a)}`;
export const contactInfoUrl = (code: string, token: string, a?: Audience | null) => `${SITE()}${audiencePath(a)}?rep=${encodeURIComponent(code)}&c=${encodeURIComponent(token)}${howFor(a)}`;
export const bookUrl = (code: string) => `${BOOK_URL}?rep=${encodeURIComponent(code)}`;

// ------------------------------------------------------------------ contacts
export type Rep = { id: string; code: string; full_name: string; company_name: string | null; email: string | null; phone_e164: string | null; active: boolean };
export type ContactInput = { full_name?: unknown; company_name?: unknown; title?: unknown; email?: unknown; phone?: unknown; notes?: unknown; audience?: unknown };
export type CleanContact = { full_name: string | null; company_name: string | null; title: string | null; email: string | null; phone_e164: string | null; notes: string | null; audience?: Audience | null };

const text = (v: unknown, max: number): string | null => { const s = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max); return s || null; };
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

/** Tidies what a rep typed or a card scan returned. Needs an email or a mobile number. */
export function cleanContact(raw: ContactInput): { ok: true; value: CleanContact } | { ok: false; message: string } {
  const emailRaw = text(raw.email, 200);
  const email = emailRaw && EMAIL_RE.test(emailRaw) ? emailRaw.toLowerCase() : null;
  const phoneRaw = text(raw.phone, 40);
  const phone = phoneRaw ? normalizeE164(phoneRaw) : null;
  if (emailRaw && !email) return { ok: false, message: "That email address does not look right." };
  if (phoneRaw && !phone) return { ok: false, message: "That phone number does not look right. Use a 10-digit US or Canadian number." };
  // BI_SERVER_REP_CODE_LOGIN_v1 - a rep may log a firm before they have a person's details (Tony's 18 firms).
  if (!email && !phone && !text(raw.company_name, 160)) return { ok: false, message: "Enter an email address, a mobile number or the firm's name." };
  return { ok: true, value: { full_name: text(raw.full_name, 120), company_name: text(raw.company_name, 160), title: text(raw.title, 120), email, phone_e164: phone, notes: text(raw.notes, 1000), audience: audienceOf(raw.audience) } };
}

export type FollowUpDeps = {
  sendEmail: (m: { to: string; subject: string; html: string; text: string }) => Promise<unknown>;
  /** repManaged: the rep does the outreach, so the contact is kept out of Boreal's email flows. */
  mirror: (c: CleanContact, rep: Rep, opts?: { repManaged?: boolean }) => Promise<string | null>;
  /** BI_SERVER_REP_FIRMS_v1 - a firm logged without a person: find or add the company only (no CRM contact). */
  firm?: (name: string, audience: Audience | null | undefined) => Promise<string | null>;
  now?: () => Date;
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const firstName = (full: string | null) => (full ?? "").trim().split(/\s+/)[0] ?? "";
// BI_SERVER_PGI_COMPLIANCE_v1 (2026-11-19) - no figures, no lender benefit: PGI's notice. Reps meet US lenders and brokers.
export const REP_PGI_LINE = "Personal Guarantee Insurance is a claims-made policy held by the business owner who signs the personal guarantee on a business loan. If the guarantee is called, it caps the owner's personal loss, subject to the policy terms. It does not pay the whole loan, and it does not prevent default or business failure. PGicover (PGI America Ltd.) runs the US program: quotes open January 1, 2027 and policies can start from March 1, 2027. Boreal Risk Management works with PGicover to introduce the program to US lenders and brokers; applications, underwriting and policies are handled by PGicover. This offer is void where prohibited."; // BI_SERVER_US_REFERRAL_MAYA_v1
export const MAIL_ADDRESS = "Boreal Risk Management, 450 Sparling Crt SW, Edmonton, AB T6X 1G9, Canada";

/** The email a new contact gets: what PGI is, the information page, and how to book a call. */
export function followUpEmail(c: CleanContact, rep: Rep, token: string, source: "card" | "manual" | "qr"): { subject: string; html: string; text: string } {
  const hi = firstName(c.full_name) ? `Hi ${firstName(c.full_name)},` : "Hello,";
  const why = source === "qr"
    ? "Thanks for your interest in Personal Guarantee Insurance. Here is the information you asked for."
    : `${rep.full_name} passed your details to us after speaking with you. Here is the information on Personal Guarantee Insurance.`;
  const info = contactInfoUrl(rep.code, token, c.audience), book = bookUrl(rep.code);
  const lines = [
    hi, "", why, "",
    REP_PGI_LINE, // BI_SERVER_PGI_COMPLIANCE_v1
    "", `${c.audience === "broker" ? "The details for commercial loan brokers" : c.audience === "lender" ? "The details for banks and lenders" : "The details for banks, lenders and brokers"}: ${info}`, `Book a 15-minute call or a Teams meeting: ${book}`, "Or call us at (866) 631-8939.",
    "", "Boreal Risk Management", "", `You are getting this one email because ${source === "qr" ? "you asked for it on our page" : `you spoke with ${rep.full_name}`}. If you would rather not hear from us, reply with "unsubscribe".`, MAIL_ADDRESS,
  ];
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#0b1f3a;max-width:600px">
<p>${esc(hi)}</p><p>${esc(why)}</p>
<p>${esc(REP_PGI_LINE)}</p>
<p><a href="${esc(info)}" style="display:inline-block;background:#0b1f3a;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">See the details for lenders and brokers</a></p>
<p><a href="${esc(book)}" style="color:#0b1f3a;font-weight:bold">Book a 15-minute call or a Teams meeting</a>, or call us at (866) 631-8939.</p>
<p>Boreal Risk Management</p>
<p style="font-size:12px;color:#475569">You are getting this one email because ${esc(source === "qr" ? "you asked for it on our page" : `you spoke with ${rep.full_name}`)}. If you would rather not hear from us, reply with "unsubscribe".<br>${esc(MAIL_ADDRESS)}</p>
<img src="${esc(API())}/api/v1/field/o/${esc(token)}.gif" width="1" height="1" alt="" style="display:block;border:0">
</div>`;
  return { subject: "Personal Guarantee Insurance: the details for lenders and brokers", html, text: lines.join("\n") };
}

/** The one text that follows when the email was not opened. */
export function followUpSms(rep: Rep, token: string, audience?: Audience | null): string {
  return `Boreal Risk Management: ${firstName(rep.full_name) || "our colleague"} shared your details with us. Personal Guarantee Insurance info for lenders and brokers: ${contactInfoUrl(rep.code, token, audience)} Reply STOP to opt out.`;
}

/** Logs a contact against the rep (one row per rep and email, or rep and phone), tags the CRM contact, and sends the
 *  information email once. Returns the row and whether it was new. */
/** BI_SERVER_REP_STAGES_v1 - sendInfo: the rep ticked "email them the PGI information". Contacts a rep adds get nothing
 *  from Boreal otherwise (the rep does the outreach); people who asked on the QR page still get the one email. */
export type AddOptions = { sendInfo?: boolean; stage?: RepStage | null };
export async function addFieldContact(db: Q, rep: Rep, c: CleanContact, source: "card" | "manual" | "qr", deps: FollowUpDeps, opts: AddOptions = {}): Promise<{ id: string; created: boolean; emailed: boolean }> {
  const now = (deps.now ?? (() => new Date()))();
  const firmOnly = !c.email && !c.phone_e164; // BI_SERVER_REP_CODE_LOGIN_v1
  const found = await db.query(
    `SELECT id::text, track_token, email_sent_at, contact_id::text FROM bi_field_contacts
      WHERE rep_id = $1::uuid AND (($2::text IS NOT NULL AND lower(email) = $2) OR ($3::text IS NOT NULL AND phone_e164 = $3)
            OR ($4::boolean AND email IS NULL AND phone_e164 IS NULL AND lower(company_name) = lower($5::text)))
      ORDER BY created_at ASC LIMIT 1`, [rep.id, c.email, c.phone_e164, firmOnly, c.company_name]);
  let id: string, token: string, created = false, alreadyEmailed = false;
  if (found.rows[0]) {
    id = found.rows[0].id; token = found.rows[0].track_token; alreadyEmailed = Boolean(found.rows[0].email_sent_at);
    await db.query(
      `UPDATE bi_field_contacts SET full_name = COALESCE($2, full_name), company_name = COALESCE($3, company_name), title = COALESCE($4, title),
              email = COALESCE($5, email), phone_e164 = COALESCE($6, phone_e164), notes = COALESCE($7, notes), audience = COALESCE($8, audience), updated_at = now()
        WHERE id = $1::uuid`, [id, c.full_name, c.company_name, c.title, c.email, c.phone_e164, c.notes, c.audience ?? null]);
  } else {
    token = newTrackToken(); created = true;
    const ins = await db.query(
      `INSERT INTO bi_field_contacts (rep_id, full_name, company_name, title, email, phone_e164, notes, source, track_token, audience)
       VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text`,
      [rep.id, c.full_name, c.company_name, c.title, c.email, c.phone_e164, c.notes, source, token, c.audience ?? null]);
    id = ins.rows[0].id;
  }
  const stage = opts.stage ?? (created && source !== "qr" ? "contacted" : null);
  if (stage) await setRepStage(db, id, stage, null);
  if (firmOnly) {
    try {
      const companyId = deps.firm && c.company_name ? await deps.firm(c.company_name, c.audience) : null;
      if (companyId) await db.query(`UPDATE bi_field_contacts SET company_id = $2::uuid WHERE id = $1::uuid`, [id, companyId]);
    } catch (err) { logger.warn({ err: String(err), field_contact_id: id }, "[field-reps] firm save failed"); }
    return { id, created, emailed: false };
  }
  try {
    const contactId = await deps.mirror(c, rep, { repManaged: source !== "qr" });
    if (contactId) await db.query(`UPDATE bi_field_contacts SET contact_id = $2::uuid WHERE id = $1::uuid`, [id, contactId]);
  } catch (err) { logger.warn({ err: String(err), field_contact_id: id }, "[field-reps] CRM tag failed"); }

  let emailed = false;
  const wanted = source === "qr" || opts.sendInfo === true; // BI_SERVER_REP_STAGES_v1
  if (wanted && c.email && !alreadyEmailed && !pgiMarketingHeld() && !(await repSuppressed(db,id))) { // BI_SERVER_PGI_MARKETING_HOLD_v1
    const m = followUpEmail(c, rep, token, source);
    try {
      await deps.sendEmail({ to: c.email, ...m });
      emailed = true;
      await db.query(
        `UPDATE bi_field_contacts SET email_sent_at = $2, email_error = NULL,
                sms_due_at = CASE WHEN $4::boolean AND phone_e164 IS NOT NULL AND sms_sent_at IS NULL THEN $3 ELSE sms_due_at END WHERE id = $1::uuid`,
        // Someone who asked on the information page has already seen it: no text follows for them.
        [id, now.toISOString(), new Date(now.getTime() + SMS_AFTER_HOURS * 3600_000).toISOString(), source !== "qr"]);
    } catch (err) {
      await db.query(`UPDATE bi_field_contacts SET email_error = $2 WHERE id = $1::uuid`, [id, String(err instanceof Error ? err.message : err).slice(0, 300)]);
      logger.warn({ err: String(err), field_contact_id: id }, "[field-reps] information email not sent");
    }
  }
  return { id, created, emailed };
}

/** BI_SERVER_REP_STAGES_v1 - records the rep's stage for a contact (and keeps the history). */
export async function setRepStage(db: Q, fieldContactId: string, stage: RepStage, note: string | null): Promise<void> {
  await db.query(`UPDATE bi_field_contacts SET rep_stage = $2, rep_stage_at = now(), updated_at = now() WHERE id = $1::uuid`, [fieldContactId, stage]);
  await db.query(`INSERT INTO bi_field_contact_stages (field_contact_id, stage, note) VALUES ($1::uuid, $2, $3)`, [fieldContactId, stage, note]);
}

/** BI_SERVER_REP_STAGES_v1 - the rep asked for the information email to go to one contact already on their list. */
export async function sendInfoNow(db: Q, rep: Rep, fieldContactId: string, deps: FollowUpDeps): Promise<"sent" | "already" | "no_email" | "held" | "failed"> {
  const r = await db.query(
    `SELECT id::text, full_name, company_name, title, email, phone_e164, notes, audience, source, track_token, email_sent_at
       FROM bi_field_contacts WHERE id = $1::uuid AND rep_id = $2::uuid`, [fieldContactId, rep.id]);
  const row = r.rows[0];
  if (!row) return "failed";
  if (row.email_sent_at) return "already";
  if (!row.email) return "no_email";
  if (pgiMarketingHeld() || await repSuppressed(db,fieldContactId)) return "held";
  const c: CleanContact = { full_name: row.full_name, company_name: row.company_name, title: row.title, email: row.email, phone_e164: row.phone_e164, notes: row.notes, audience: audienceOf(row.audience) };
  try {
    await deps.sendEmail({ to: row.email, ...followUpEmail(c, rep, row.track_token, row.source) });
    await db.query(`UPDATE bi_field_contacts SET email_sent_at = now(), email_error = NULL, updated_at = now() WHERE id = $1::uuid`, [row.id]);
    return "sent";
  } catch (err) {
    await db.query(`UPDATE bi_field_contacts SET email_error = $2 WHERE id = $1::uuid`, [row.id, String(err instanceof Error ? err.message : err).slice(0, 300)]);
    return "failed";
  }
}

/** The email was opened (the tracking image loaded) or its link was followed: no text will follow. */
export async function markOpened(db: Q, token: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return false;
  const r = await db.query(`UPDATE bi_field_contacts SET email_opened_at = COALESCE(email_opened_at, now()), sms_due_at = NULL, updated_at = now() WHERE track_token = $1 RETURNING id`, [token]);
  return r.rows.length > 0;
}

/** Texts go out on weekdays inside business hours in every US time zone: 15:00-22:00 UTC (10am-5pm Eastern in winter). */
export function smsWindowOpen(now: Date): boolean {
  const day = now.getUTCDay(), h = now.getUTCHours();
  return day >= 1 && day <= 5 && h >= 15 && h < 22;
}

/** Sends the one follow-up text to contacts whose email went unopened for 72 hours. Each row is claimed before it is
 *  sent, so two server instances cannot both text the same person. */
export async function runFollowUpSmsTick(db: Q, sendSms: (to: string, body: string) => Promise<unknown>, now: Date = new Date()): Promise<{ sent: number; failed: number; skipped: boolean }> {
  // BI_FIELD_SMS=off stops the follow-up text entirely (the email and everything else carry on).
  if (String(process.env.BI_FIELD_SMS ?? "").trim().toLowerCase() === "off") return { sent: 0, failed: 0, skipped: true };
  if (pgiMarketingHeld()) return { sent: 0, failed: 0, skipped: true }; // BI_SERVER_PGI_MARKETING_HOLD_v1
  if (!smsWindowOpen(now)) return { sent: 0, failed: 0, skipped: true };
  const due = await db.query(
    `UPDATE bi_field_contacts fc SET sms_sent_at = $1
       FROM bi_field_reps r
      WHERE r.id = fc.rep_id AND r.active AND (NOT r.agreement_required OR r.agreement_signed_at IS NOT NULL)
        AND fc.pgi_control='rep' AND fc.rep_stage IS DISTINCT FROM 'not_interested'
        AND NOT EXISTS (SELECT FROM bi_sms_opt_outs WHERE phone_e164=fc.phone_e164)
        AND NOT EXISTS (SELECT FROM bi_suppressions s WHERE (s.contact_id=fc.contact_id OR s.phone_e164=fc.phone_e164)
          AND (s.channel IN ('all','sms') OR s.reason ~* 'unsubscribe|opt_out'))
        AND NOT EXISTS (SELECT FROM bi_engagement e WHERE e.contact_id=fc.contact_id
         AND coalesce(e.replied_at,e.booked_at,e.lost_at,e.met_at) IS NOT NULL)
        AND fc.id IN (SELECT id FROM bi_field_contacts
                       WHERE sms_sent_at IS NULL AND sms_due_at IS NOT NULL AND sms_due_at <= $1 AND email_opened_at IS NULL AND phone_e164 IS NOT NULL
                       ORDER BY sms_due_at ASC LIMIT 25 FOR UPDATE SKIP LOCKED)
      RETURNING fc.id::text, fc.phone_e164, fc.track_token, fc.audience, r.code, r.full_name`, [now.toISOString()]);
  let sent = 0, failed = 0;
  for (const row of due.rows) {
    try {
      await sendSms(row.phone_e164, followUpSms({ code: row.code, full_name: row.full_name } as Rep, row.track_token, audienceOf(row.audience)));
      sent += 1;
    } catch (err) {
      failed += 1;
      await db.query(`UPDATE bi_field_contacts SET sms_error = $2 WHERE id = $1::uuid`, [row.id, String(err instanceof Error ? err.message : err).slice(0, 300)]);
    }
  }
  if (sent || failed) logger.info({ sent, failed }, "[field-reps] follow-up texts");
  return { sent, failed, skipped: false };
}

/** A stable short reference for logs (never the token itself). */
export const tokenRef = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 8);

/** Only the original firm owner can delegate. No agreement or historical credit changes. */
export async function controlOutreach(db:Q,repId:string,fieldId:string,mode:"rep"|"enroll"|"handoff"){
 const result=await db.query(`WITH changed AS (
   UPDATE bi_field_contacts f SET pgi_control=$3,updated_at=now()
   FROM bi_pgi_owners o WHERE f.id=$1 AND f.rep_id=$2 AND f.id=o.field_id
   RETURNING f.id,f.contact_id,o.company_id,f.rep_id
 ) INSERT INTO bi_pgi_evidence(company_id,contact_id,rep_id,source,channel,account,external_id,
 kind,occurred_at,verified,qualifying,audit)
 SELECT company_id,contact_id,rep_id,'rep_control','field',rep_id::text,gen_random_uuid()::text,
 $3,now(),true,false,jsonb_build_object('field_id',id) FROM changed RETURNING id`,[fieldId,repId,mode]);
 return !!result.rows.length;
}

async function repSuppressed(db: Q,id: string) {
  const result=await db.query(`SELECT 1 FROM bi_field_contacts f LEFT JOIN bi_contacts c ON c.id=f.contact_id
    WHERE f.id=$1 AND (c.outreach_excluded OR f.rep_stage='not_interested' OR EXISTS (
      SELECT FROM bi_suppressions s WHERE (s.contact_id=f.contact_id OR lower(s.email)=lower(f.email)
      OR lower(s.identifier)=lower(f.email)) AND s.channel IN ('all','email')))`,[id]);
  return result.rows.length>0;
}
