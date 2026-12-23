// BI_SERVER_PGI_REGISTER_v1 (Todd 2026-11-29) - the register of banks and lenders we introduced, and the partner intake.
// Staff (mounted at /api/v1/bi behind requireAuth):
//   GET  /pgi-register                     the register with its evidence, and the private links
//   POST /pgi-register/links               { label } -> a new private link (Admin); the link is shown once
//   POST /pgi-register/links/:id/revoke    switch a link off (Admin)
//   GET  /pgi-register/intake-link/:contactId   the contact's own intake link, to send by hand
// Public (mounted at /api/v1/bi):
//   GET  /public/pgi-register?k=<token>    the read-only register for PGI America (Craig)
//   GET  /public/partner-intake?t=<token>  who the intake link is for (and records that it was opened)
//   POST /public/partner-intake            { t?, answers } send the intake
import express, { type Request, type Response } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { ipRateLimit } from "../lib/ipRateLimit";
import { sendBiMarketingEmail } from "../services/biSendgridService";
import { deliveryFor, runWeeklyTick, saveWeeklySettings, sendWeekly, weeklySettings } from "../services/pgiRegister/weekly"; // BI_SERVER_REGISTER_WEEKLY_v1
import {
  cleanAnswers, contactFromIntakeToken, hashToken, intakeProblems, intakeUrl, newReportToken, openReportLink, registerReport, repContacts, syncRegister,
  type Db,
} from "../services/pgiRegister/register";

const db = () => pool as unknown as Db;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isAdmin = (req: Request) => ["admin", "owner"].includes(String((req as any).user?.role ?? "").toLowerCase());
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => {
  fn(req, res).catch((err) => {
    logger.error({ err: (err as Error)?.message, path: req.path }, "bi.pgi_register.failed");
    if (!res.headersSent) res.status(500).json({ ok: false, error: "internal_error" });
  });
};
const SITE = "https://www.boreal.insure";

export const pgiRegisterStaffRouter = express.Router();
pgiRegisterStaffRouter.get("/pgi-register", wrap(async (_req, res) => {
  await syncRegister(db());
  const [rows, links, reps] = await Promise.all([
    registerReport(db()),
    db().query(`SELECT id::text, label, created_by, created_at, revoked_at, last_viewed_at, views FROM bi_pgi_report_links ORDER BY created_at DESC`),
    repContacts(db()), // BI_SERVER_REP_REGISTER_v1 - every rep contact, registered or not
  ]);
  res.json({ ok: true, rows, links: links.rows, rep_contacts: reps });
}));
pgiRegisterStaffRouter.post("/pgi-register/links", wrap(async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ ok: false, error: "admin_only", message: "Only an Admin can make a link." });
  const label = String(req.body?.label ?? "").trim().slice(0, 120) || "PGI America";
  const token = newReportToken();
  const by = String((req as any).user?.name ?? "").slice(0, 120) || null;
  const r = await db().query(`INSERT INTO bi_pgi_report_links (token_hash, label, created_by) VALUES ($1, $2, $3) RETURNING id::text`, [hashToken(token), label, by]);
  res.status(201).json({ ok: true, id: r.rows[0].id, url: `${SITE}/pgi-register?k=${token}` });
}));
// BI_SERVER_REGISTER_WEEKLY_v1 - the Friday registration email to PGI America.
const emailOk = (v: unknown) => { const x = String(v ?? "").trim().toLowerCase(); return x && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) ? x.slice(0, 200) : null; };
pgiRegisterStaffRouter.get("/pgi-register/weekly", wrap(async (_req, res) => {
  const [s, sends] = await Promise.all([weeklySettings(db()),
    db().query(`SELECT sent_at, to_address, cc_address, firms, new_firms, is_test FROM bi_pgi_register_sends ORDER BY sent_at DESC LIMIT 12`)]);
  const delivery = await deliveryFor(db(), sends.rows.slice(0, 4)).catch((err) => { logger.warn({ err: (err as Error)?.message }, "bi.pgi_register.delivery_lookup_failed"); return []; }); // BI_SERVER_REGISTER_WEEKLY_v4
  res.json({ ok: true, settings: s, sends: sends.rows.map((r: any, i: number) => ({ ...r, delivery: delivery[i] ?? null })) });
}));
pgiRegisterStaffRouter.put("/pgi-register/weekly", wrap(async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ ok: false, error: "admin_only", message: "Only an Admin can change this." });
  const to = emailOk(req.body?.to_address);
  const ccList = String(req.body?.cc_address ?? "").split(/[,;\s]+/).map(emailOk).filter((x): x is string => !!x); // BI_SERVER_REGISTER_WEEKLY_v2
  const cc = ccList.length ? ccList.join(", ").slice(0, 500) : null;
  if (req.body?.enabled && !to) return res.status(400).json({ ok: false, error: "to_required", message: "Enter PGI America's notice email address first." });
  await saveWeeklySettings(db(), { enabled: !!req.body?.enabled, to_address: to, cc_address: cc }, String((req as any).user?.name ?? "").slice(0, 120) || null);
  res.json({ ok: true, settings: await weeklySettings(db()) });
}));
pgiRegisterStaffRouter.post("/pgi-register/weekly/test", wrap(async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ ok: false, error: "admin_only", message: "Only an Admin can send this." });
  const to = emailOk(req.body?.to);
  if (!to) return res.status(400).json({ ok: false, error: "to_required", message: "Enter the address for the test." });
  await syncRegister(db());
  const r = await sendWeekly(db(), (m) => sendBiMarketingEmail(m), { to, cc: null, now: new Date(), test: true, weekKey: null });
  res.json({ ok: true, ...r });
}));
export function startRegisterWeeklyJob(): void {
  const tick = () => { void syncRegister(db()).then(() => runWeeklyTick(db(), (m) => sendBiMarketingEmail(m)))
    .catch((err) => logger.warn({ err: (err as Error)?.message }, "bi.pgi_register.weekly_failed")); };
  setInterval(tick, 30 * 60 * 1000).unref();
}
pgiRegisterStaffRouter.post("/pgi-register/links/:id/revoke", wrap(async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ ok: false, error: "admin_only", message: "Only an Admin can switch a link off." });
  if (!UUID.test(String(req.params.id))) return res.status(404).json({ ok: false, error: "not_found" });
  await db().query(`UPDATE bi_pgi_report_links SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [req.params.id]);
  res.json({ ok: true });
}));
pgiRegisterStaffRouter.get("/pgi-register/intake-link/:contactId", wrap(async (req, res) => {
  if (!UUID.test(String(req.params.contactId))) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true, url: intakeUrl(String(req.params.contactId)) });
}));

const openLimiter = ipRateLimit({ windowMs: 60 * 1000, limit: 60 });
const sendLimiter = ipRateLimit({ windowMs: 60 * 60 * 1000, limit: 20 });
export const pgiRegisterPublicRouter = express.Router();

pgiRegisterPublicRouter.get("/public/pgi-register", openLimiter, wrap(async (req, res) => {
  const link = await openReportLink(db(), String(req.query.k ?? ""));
  if (!link) return res.status(404).json({ ok: false, error: "not_found", message: "This link is not valid or has been switched off." });
  await syncRegister(db());
  // BI_SERVER_REP_REGISTER_v1 - which rep introduced a firm is ours; PGI sees Boreal Risk Management as the introducer.
  const rows = (await registerReport(db())).map(({ rep_id: _r, rep_name: _n, ...x }) => x);
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, label: link.label, generated_at: new Date().toISOString(), rows });
}));

pgiRegisterPublicRouter.get("/public/partner-intake", openLimiter, wrap(async (req, res) => {
  const contactId = contactFromIntakeToken(String(req.query.t ?? ""));
  if (!contactId) return res.json({ ok: true, contact: null });
  const c = await db().query(
    `SELECT c.id::text, c.full_name, c.title, c.email, c.phone_e164, c.company_id::text,
            coalesce(nullif(co.legal_name, ''), c.organization_name) AS company, co.website, co.country
       FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id WHERE c.id = $1`,
    [contactId],
  );
  const row = c.rows[0];
  if (!row) return res.json({ ok: true, contact: null });
  // The page is a real browser running the form, not a mail scanner following a link.
  await db().query(
    `INSERT INTO bi_partner_intakes (contact_id, company_id, email, opened_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (contact_id) WHERE contact_id IS NOT NULL DO UPDATE SET opened_at = coalesce(bi_partner_intakes.opened_at, now()), updated_at = now()`,
    [row.id, row.company_id, row.email],
  );
  await db().query(`INSERT INTO bi_engagement_events (contact_id, kind, detail) VALUES ($1, 'intake_opened', '{}'::jsonb)`, [row.id]).catch((err) =>
    logger.warn({ err: (err as Error)?.message }, "bi.pgi_register.event_failed"));
  res.json({ ok: true, contact: { name: row.full_name, title: row.title, email: row.email, phone: row.phone_e164, company: row.company, website: row.website, country: row.country } });
}));

/** BI_SERVER_LENDER_PARTNER_LIST_v1 - a bank or lender that finishes the sign-up goes on the Lenders list (one row per
 *  institution; a row hidden earlier, such as one copied from Boreal Financial's list, comes back with the new details).
 *  No login is set up and no text is sent: staff do that from the list. */
export async function addSignedUpLender(a: ReturnType<typeof cleanAnswers>, intakeId: string | null): Promise<string | null> {
  const name = (a.institution.legal_name ?? "").trim();
  if (!name) return null;
  const who = a.people.signer?.name ? a.people.signer : a.people.decision_maker?.name ? a.people.decision_maker : a.submitter;
  const country = /^us$/i.test(a.institution.country ?? "") ? "US" : "CA";
  const existing = (await db().query(`SELECT id::text FROM bi_lenders WHERE lower(btrim(company_name)) = lower($1) ORDER BY on_partner_list DESC, created_at LIMIT 1`, [name])).rows[0];
  if (existing) {
    await db().query(
      `UPDATE bi_lenders SET on_partner_list = true, is_active = true, partner_source = 'signup', intake_id = coalesce($2::uuid, intake_id),
              website_url = coalesce(nullif(website_url, ''), $3), contact_full_name = coalesce(nullif(contact_full_name, ''), $4),
              contact_email = coalesce(nullif(contact_email, ''), $5), contact_phone_e164 = coalesce(nullif(contact_phone_e164, ''), $6), country = coalesce(country, $7)
        WHERE id = $1::uuid`, [existing.id, intakeId, a.institution.website || null, who?.name || null, who?.email?.toLowerCase() || null, who?.phone || null, country]);
    return existing.id;
  }
  const r = await db().query(
    `INSERT INTO bi_lenders (company_name, website_url, country, contact_full_name, contact_email, contact_phone_e164, is_active, on_partner_list, partner_source, intake_id)
     VALUES ($1, $2, $3, $4, $5, $6, true, true, 'signup', $7::uuid) RETURNING id::text`,
    [name, a.institution.website || null, country, who?.name || null, who?.email?.toLowerCase() || null, who?.phone || null, intakeId]);
  return r.rows[0]?.id ?? null;
}

/** Who hears that an intake came in: BI_INTAKE_NOTIFY, else the reply-to address of the running flows. */
async function notifyList(): Promise<string[]> {
  const fromEnv = String(process.env.BI_INTAKE_NOTIFY ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (fromEnv.length) return fromEnv;
  const r = await db().query(`SELECT DISTINCT reply_to FROM bi_flows WHERE status = 'active' AND reply_to IS NOT NULL AND reply_to <> ''`);
  return r.rows.map((x) => String(x.reply_to)).filter((x) => x.includes("@"));
}

pgiRegisterPublicRouter.post("/public/partner-intake", sendLimiter, wrap(async (req, res) => {
  const answers = cleanAnswers(req.body?.answers);
  const problems = intakeProblems(answers);
  if (problems.length) return res.status(400).json({ ok: false, error: "incomplete", problems });
  let contactId = contactFromIntakeToken(String(req.body?.t ?? ""));
  if (!contactId && answers.submitter?.email) {
    contactId = (await db().query(`SELECT id::text FROM bi_contacts WHERE lower(email) = lower($1) LIMIT 1`, [answers.submitter.email])).rows[0]?.id ?? null;
  }
  let companyId: string | null = contactId
    ? (await db().query(`SELECT company_id::text FROM bi_contacts WHERE id = $1`, [contactId])).rows[0]?.company_id ?? null
    : null;
  if (!companyId && answers.institution.legal_name) {
    companyId = (await db().query(`SELECT id::text FROM bi_companies WHERE lower(legal_name) = lower($1) OR lower(operating_name) = lower($1) LIMIT 1`, [answers.institution.legal_name])).rows[0]?.id ?? null;
  }
  const has = answers.existing.has_agreement === "yes";
  const vals = [contactId, companyId, answers.submitter?.email ?? null, JSON.stringify(answers), has, answers.existing.with, answers.existing.since,
    String(req.ip ?? "").slice(0, 80), String(req.get("user-agent") ?? "").slice(0, 300)];
  const cols = `(contact_id, company_id, email, submitted_at, answers, existing_agreement, existing_agreement_with, existing_agreement_since, attested_at, consent_at, ip, user_agent)
       VALUES ($1, $2, $3, now(), $4::jsonb, $5, $6, $7, now(), now(), $8, $9)`;
  const sql = contactId
    ? `INSERT INTO bi_partner_intakes ${cols}
       ON CONFLICT (contact_id) WHERE contact_id IS NOT NULL DO UPDATE SET company_id = coalesce(EXCLUDED.company_id, bi_partner_intakes.company_id),
         email = EXCLUDED.email, submitted_at = now(), answers = EXCLUDED.answers, existing_agreement = EXCLUDED.existing_agreement,
         existing_agreement_with = EXCLUDED.existing_agreement_with, existing_agreement_since = EXCLUDED.existing_agreement_since,
         attested_at = now(), consent_at = now(), ip = EXCLUDED.ip, user_agent = EXCLUDED.user_agent, updated_at = now()
       RETURNING id::text`
    : `INSERT INTO bi_partner_intakes ${cols} RETURNING id::text`;
  const saved = await db().query(sql, vals);
  if (contactId) {
    await db().query(`INSERT INTO bi_engagement_events (contact_id, kind, detail) VALUES ($1, 'intake_sent', $2::jsonb)`,
      [contactId, JSON.stringify({ intake_id: saved.rows[0]?.id })]).catch(() => undefined);
  }
  await syncRegister(db()).catch((err) => logger.warn({ err: (err as Error)?.message }, "bi.pgi_register.sync_failed"));
  if (answers.kind !== "broker") await addSignedUpLender(answers, saved.rows[0]?.id ?? null).catch((err) => logger.warn({ err: (err as Error)?.message }, "bi.pgi_register.lender_add_failed"));
  const to = await notifyList().catch(() => [] as string[]);
  if (to.length) {
    const lines = [
      `${answers.institution.legal_name} sent the ${answers.kind === "broker" ? "broker" : "partner"} intake.`,
      `From: ${answers.submitter?.name ?? ""} (${answers.submitter?.email ?? ""})`,
      `Type: ${answers.institution.type ?? ""}`,
      `Existing agreement for personal guarantee insurance: ${answers.existing.has_agreement}${has ? ` (with ${answers.existing.with}, since ${answers.existing.since ?? "not given"})` : ""}`,
      answers.kind === "broker" ? "Brokers are not on the PGI register yet; the answers are saved with the contact." : "It is on the PGI register in Insurance > Marketing.",
    ];
    const html = lines.map((l) => `<p>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`).join("");
    for (const addr of to) {
      await sendBiMarketingEmail({ to: addr, subject: `${answers.kind === "broker" ? "Broker" : "Partner"} intake: ${answers.institution.legal_name}`, text: lines.join("\n"), html, transactional: true })
        .catch((err) => logger.warn({ err: (err as Error)?.message }, "bi.pgi_register.notify_failed"));
    }
  }
  res.status(201).json({ ok: true });
}));
