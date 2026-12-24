// BI_PGI_ALIGNMENT_v56 — staff CRUD for lenders.
import { Router } from "express";
import { pool } from "../db";
import { ok, badRequest } from "../utils/apiResponse";
import { mirrorToContact } from "../services/crmMirrorService";
import { logger } from "../platform/logger";
import { normalizeE164 } from "../util/phoneE164"; // BI_SERVER_BLOCK_v414_LENDER_LOGIN_PROVISION_v1
import crypto from "node:crypto";
// BI_SERVER_BLOCK_v235_LIVE_KEY_GATE_v1
import twilio from "twilio";
import { revokeLenderApiKey } from "../services/lenderApiKeyRevoke"; // BI_SERVER_v784_LENDER_KEY_REVOKE
const router = Router(); const COUNTRY_RE = /^(CA|US)$/;

// BI_SERVER_BLOCK_v183_ADMIN_LENDER_ROLE_GATE_v1
// All routes in this file are admin-only. Mount-level requireAuth
// only verifies token validity; it does not check role. Without
// this gate any authenticated user (lender, referrer, fresh OTP)
// could mint API keys for other lenders. Inline gate so we don't
// need to touch the auth.ts module exports.
router.use((req: any, res: any, next: any) => {
  const role = String((req.user as { role?: string } | undefined)?.role ?? "").toLowerCase();
  if (role !== "admin") {
    return res.status(403).json({ status: "error", error: "ADMIN_ONLY" });
  }
  next();
});

// BI_SERVER_BLOCK_v235_LIVE_KEY_GATE_v1 — single-number SMS.
// BI_SERVER_BLOCK_v412_LENDER_SMS_NORMALIZE_AND_PURGE_v1 — normalize the destination to
// bare E.164 (stored numbers like "+1 (587) 581-5330" were rejected by Twilio) and
// return a real result instead of swallowing it, so the portal can show sent/failed.
type BiSmsResult = { sent: boolean; skipped?: boolean; error?: string; to: string };
function toE164(raw: string): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (hasPlus) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return `+${digits}`;
}
async function sendBiSms(to: string, body: string): Promise<BiSmsResult> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const tok = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM;
  const e164 = toE164(to);
  if (!sid || !tok || !from) {
    logger.warn({ to }, "[v235] Twilio not configured — SMS skipped");
    return { sent: false, skipped: true, error: "twilio_not_configured", to: e164 ?? to };
  }
  if (!e164) {
    logger.error({ to }, "[v412] invalid phone — SMS skipped");
    return { sent: false, error: "invalid_phone", to };
  }
  try {
    const client = twilio(sid, tok);
    const msg = await client.messages.create({ from, to: e164, body });
    logger.info({ to: e164, sid: msg.sid }, "[v412] SMS sent");
    return { sent: true, to: e164 };
  } catch (err: any) {
    logger.error({ err, to: e164 }, "[v235] SMS send failed");
    return { sent: false, error: err?.message ? String(err.message) : "send_failed", to: e164 };
  }
}

// BI_SERVER_BLOCK_v414_LENDER_LOGIN_PROVISION_v1 — staff-created lenders/contacts must
// also land in bi_lender_login_contacts (the table the lender-login OTP checks) or they
// can never sign in. Idempotent: skips if an active login row already matches.
async function provisionLoginContact(lenderId: string, opts: { phone?: string | null; email?: string | null; full_name?: string | null; role?: string | null }): Promise<void> {
  const phone = opts.phone ? normalizeE164(opts.phone) : null;
  const email = opts.email && opts.email.trim() ? opts.email.trim().toLowerCase() : null;
  if (!phone && !email) return;
  try {
    await pool.query(
      `INSERT INTO bi_lender_login_contacts (lender_id, email, phone_e164, full_name, role, is_active)
       SELECT $1, $2, $3, $4, $5, TRUE
        WHERE NOT EXISTS (
          SELECT 1 FROM bi_lender_login_contacts lc
           WHERE lc.lender_id = $1 AND lc.is_active = TRUE
             AND ( ($3::text IS NOT NULL AND lc.phone_e164 = $3)
                OR ($2::text IS NOT NULL AND LOWER(lc.email) = $2) ) )`,
      [lenderId, email, phone, opts.full_name ?? null, opts.role ?? null],
    );
  } catch (err) {
    logger.error({ err, lenderId }, "[v414] provisionLoginContact failed");
  }
}

// BI_SERVER_BLOCK_v237_REVOKE_KEYS_ON_DEACTIVATE_v1 — revoke all active API keys for a lender.
// Returns the count actually flipped so callers can echo it.
async function revokeLenderKeys(lenderId: string): Promise<number> {
  const r = await pool.query<{ id: string }>(
    `UPDATE bi_lender_api_keys
        SET is_active = FALSE, revoked_at = NOW()
      WHERE lender_id = $1 AND is_active = TRUE
      RETURNING id`,
    [lenderId],
  );
  if (r.rowCount && r.rowCount > 0) {
    await pool.query(
      `INSERT INTO bi_activity (application_id, actor_type, event_type, summary, meta)
       VALUES (NULL, 'staff', 'lender_keys_bulk_revoked', $1, $2::jsonb)`,
      [
        `Auto-revoked ${r.rowCount} API key(s) for lender ${lenderId} on deactivation`,
        JSON.stringify({ lender_id: lenderId, revoked_key_ids: r.rows.map((x) => x.id) }),
      ],
    ).catch(() => {});
  }
  return r.rowCount ?? 0;
}


router.get("/admin/lenders", async (req, res) => { const inc = String(req.query?.include_inactive ?? "").toLowerCase(); const includeInactive = inc === "true" || inc === "1"; const where = includeInactive ? "" : "WHERE is_active = TRUE AND on_partner_list = TRUE"; /* BI_SERVER_LENDER_PARTNER_LIST_v1 - only lenders who signed up */ const r = await pool.query(`SELECT id, company_name, website_url, address_line1, city, province, postal_code, country, contact_full_name, contact_email, contact_phone_e164, is_active, created_at FROM bi_lenders ${where} ORDER BY company_name`); return ok(res, { lenders: r.rows }); });

// BI_SERVER_BLOCK_v247_BI_API_FIXES_v1 -- staff portal lists referrers from
// the Referrer page in the BI silo. Route was missing -> 404. The master
// schema bi_referrers shape has company_name/full_name/phone_e164, while
// the pgi_alignment migration adds first_name/last_name/phone columns;
// SELECT * is the safest projection here since both shapes exist in the
// wild. Frontend tolerates either field set.
router.get("/admin/referrers", async (_req, res) => {
  try {
    const r = await pool.query(
      `SELECT * FROM bi_referrers ORDER BY created_at DESC NULLS LAST LIMIT 500`,
    );
    return ok(res, { referrers: r.rows });
  } catch (err) {
    logger.error({ err }, "list referrers failed");
    return ok(res, { referrers: [] });
  }
});

// BI_SERVER_REFERRER_DELETE_v1 (Todd 2026-12-23) - admins remove a sign-up that never went anywhere (an unnamed referrer
// awaiting a profile). A referrer with referrals, applications or commissions is refused and kept.
router.delete("/admin/referrers/:id", async (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ status: "error", error: "REFERRER_NOT_FOUND" });
  try {
    const used = await pool.query(
      `SELECT (SELECT count(*) FROM bi_referrals WHERE referrer_id = $1::uuid)::int
            + (SELECT count(*) FROM bi_applications WHERE referrer_id = $1::uuid)::int AS n`, [id]);
    if (Number(used.rows[0]?.n ?? 0) > 0) return res.status(409).json({ status: "error", error: "REFERRER_IN_USE", message: "This referrer has referrals or applications, so it is kept." });
    const r = await pool.query(`DELETE FROM bi_referrers WHERE id = $1::uuid`, [id]);
    if (!r.rowCount) return res.status(404).json({ status: "error", error: "REFERRER_NOT_FOUND" });
    return ok(res, { deleted: true });
  } catch (err: any) {
    if (err?.code === "23503") return res.status(409).json({ status: "error", error: "REFERRER_IN_USE", message: "This referrer has records, so it is kept." });
    logger.error({ err }, "delete referrer failed");
    return res.status(500).json({ status: "error", error: "DELETE_FAILED" });
  }
});

// BI_SERVER_BLOCK_BI_ADMIN_REFERRER_DETAIL_v1
// Staff portal drills into a referrer to see the four related sets the
// detail panel expects: the referrer row itself, the referrals they
// generated, the BI applications matched to them, and the commission
// ledger entries. Shape mirrors BIReferrerManagement.tsx Detail type.
// Unknown ids return 404 so the portal can render an empty state
// instead of a generic API_ERROR. All queries are read-only and
// capped at 500 rows.
router.get("/admin/referrers/:id/detail", async (req, res) => {
  const id = req.params.id;
  try {
    const refRow = await pool.query(`SELECT * FROM bi_referrers WHERE id = $1 LIMIT 1`, [id]);
    if (refRow.rowCount === 0) {
      return res.status(404).json({ status: "error", error: "REFERRER_NOT_FOUND" });
    }
    const referrals = await pool.query(
      `SELECT id, full_name, company_name, email, phone_e164, ref_code, sms_sent_at,
              application_id, application_created, matched_at, status, created_at
         FROM bi_referrals
        WHERE referrer_id = $1
        ORDER BY created_at DESC NULLS LAST
        LIMIT 500`,
      [id],
    );
    const applications = await pool.query(
      `SELECT a.id, a.application_code,
              COALESCE(a.business_name, a.company_name) AS business_name,
              a.stage, a.status, a.annual_premium, a.policy_id, a.updated_at
         FROM bi_applications a
        WHERE a.referrer_id = $1
        ORDER BY a.updated_at DESC NULLS LAST
        LIMIT 500`,
      [id],
    );
    const commissions = await pool.query(
      `SELECT c.id, c.amount, c.status, c.accrued_at, c.payable_at, c.paid_at,
              c.application_id,
              COALESCE(a.business_name, a.company_name) AS business_name
         FROM bi_referrer_commissions c
         LEFT JOIN bi_applications a ON a.id = c.application_id
        WHERE c.referrer_id = $1
        ORDER BY c.accrued_at DESC NULLS LAST
        LIMIT 500`,
      [id],
    );
    return ok(res, {
      detail: {
        referrer: refRow.rows[0],
        referrals: referrals.rows,
        applications: applications.rows,
        commissions: commissions.rows,
      },
    });
  } catch (err) {
    logger.error({ err, id }, "referrer detail failed");
    return res.status(500).json({ status: "error", error: "REFERRER_DETAIL_FAILED" });
  }
});
router.post("/admin/lenders", async (req, res) => { const b = (req.body ?? {}) as Record<string, unknown>; const company_name = String(b.company_name ?? "").trim(); const contact_full_name = String(b.contact_full_name ?? "").trim(); const contact_email = String(b.contact_email ?? "").trim().toLowerCase(); const contact_phone_e164 = String(b.contact_phone_e164 ?? "").trim(); const country = String(b.country ?? "CA").toUpperCase(); if (!company_name) return badRequest(res, "company_name required"); if (!contact_full_name) return badRequest(res, "contact_full_name required"); if (!contact_email) return badRequest(res, "contact_email required"); if (!contact_phone_e164) return badRequest(res, "contact_phone_e164 required"); if (!COUNTRY_RE.test(country)) return badRequest(res, "country must be CA or US"); try { const r = await pool.query<{ id: string }>(`INSERT INTO bi_lenders (company_name, website_url, address_line1, city, province, postal_code, country, contact_full_name, contact_email, contact_phone_e164, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE) RETURNING id`, [company_name,(b.website_url as string) || null,(b.address_line1 as string) || null,(b.city as string) || null,(b.province as string) || null,(b.postal_code as string) || null,country,contact_full_name, contact_email, contact_phone_e164]); const lender_id = r.rows[0]!.id; await mirrorToContact({ source: "lender_contact", full_name: contact_full_name, email: contact_email, phone_e164: contact_phone_e164, company_name, extra_tags: [`lender:${lender_id}`] }); await provisionLoginContact(lender_id, { phone: contact_phone_e164, email: contact_email, full_name: contact_full_name, role: "primary" }); /* BI_SERVER_BLOCK_v235_LIVE_KEY_GATE_v1 */ const _sms = await sendBiSms(contact_phone_e164, `Boreal Risk: ${contact_full_name}, you have been added as a lender. Sign in to the lender portal: https://www.boreal.insure/lender/login. Use this mobile number when prompted. Reply STOP to opt out.`); return ok(res, { id: lender_id, sms: _sms }); } catch (err) { logger.error({ err }, "create lender failed"); return badRequest(res, "create failed"); } });
router.patch("/admin/lenders/:id", async (req, res) => { const id = req.params.id; const b = (req.body ?? {}) as Record<string, unknown>; if (b.country !== undefined && !COUNTRY_RE.test(String(b.country).toUpperCase())) return badRequest(res, "country must be CA or US"); const setSql: string[] = []; const vals: unknown[] = [id]; let i = 2; const cols = ["company_name","website_url","address_line1","city","province","postal_code","country","contact_full_name","contact_email","contact_phone_e164","is_active"]; for (const c of cols) { if (b[c] !== undefined) { setSql.push(`${c} = $${i++}`); vals.push(c === "country" ? String(b[c]).toUpperCase() : b[c]); }} if (!setSql.length) return badRequest(res, "no fields to update"); await pool.query(`UPDATE bi_lenders SET ${setSql.join(", ")} WHERE id = $1`, vals); /* BI_SERVER_BLOCK_v237_REVOKE_KEYS_ON_DEACTIVATE_v1 */ let _keysRevoked = 0; if (b.is_active === false) { _keysRevoked = await revokeLenderKeys(id); } return ok(res, { updated: true, keys_revoked: _keysRevoked }); });
/* BI_SERVER_BLOCK_v237_REVOKE_KEYS_ON_DEACTIVATE_v1 — atomically revoke API keys on lender deactivation */
router.delete("/admin/lenders/:id", async (req, res) => {
  const id = req.params.id;
  await pool.query(`UPDATE bi_lenders SET is_active = FALSE WHERE id = $1`, [id]);
  const revoked = await revokeLenderKeys(id);
  return ok(res, { deactivated: true, keys_revoked: revoked });
});

// BI_SERVER_BLOCK_v412_LENDER_SMS_NORMALIZE_AND_PURGE_v1 — HARD delete (admin-only; this
// whole router is admin-gated at the top). All child FKs are ON DELETE CASCADE (api keys,
// contacts, login contacts) or SET NULL (applications, CRM contacts), so this removes the
// lender + its own records and only nulls the lender link on applications — apps are kept.
router.delete("/admin/lenders/:id/purge", async (req, res) => {
  const id = req.params.id;
  const r = await pool.query(`DELETE FROM bi_lenders WHERE id = $1 RETURNING id`, [id]);
  if (!r.rowCount) return badRequest(res, "lender not found");
  return ok(res, { purged: true, id });
});

// BI_SERVER_BLOCK_v412_LENDER_SMS_NORMALIZE_AND_PURGE_v1 — re-send the lender invite SMS.
// BI_SERVER_PARTNER_TRACKER_v1 - lender partners from first reply to active seller, and the "trained" tick.
router.get("/admin/lenders/partner-tracker", async (_req, res) => {
  const { partnerTracker } = await import("../services/partnerTracker");
  return ok(res, await partnerTracker(pool as any));
});
router.post("/admin/lenders/:id/trained", async (req, res) => {
  const trained = (req.body as any)?.trained !== false;
  const who = String((req.user as any)?.name ?? (req.user as any)?.staffUserId ?? "staff").slice(0, 120);
  const r = await pool.query(`UPDATE bi_lenders SET trained_at = CASE WHEN $2 THEN coalesce(trained_at, now()) ELSE NULL END, trained_by = CASE WHEN $2 THEN $3 ELSE NULL END WHERE id = $1::uuid`, [req.params.id, trained, who]);
  if (!r.rowCount) return res.status(404).json({ error: { code: "lender_not_found" } });
  return ok(res, { trained });
});
router.post("/admin/lenders/:id/resend-invite", async (req, res) => {
  const id = req.params.id;
  const lr = await pool.query<{ company_name: string; contact_full_name: string | null; contact_phone_e164: string | null }>(
    `SELECT company_name, contact_full_name, contact_phone_e164 FROM bi_lenders WHERE id = $1`,
    [id],
  );
  if (!lr.rowCount) return badRequest(res, "lender not found");
  const row = lr.rows[0]!;
  if (!row.contact_phone_e164) return badRequest(res, "lender has no contact phone");
  const sms = await sendBiSms(
    row.contact_phone_e164,
    `Boreal Risk: ${row.contact_full_name || "your lender account"}, sign in to the lender portal: https://www.boreal.insure/lender/login. Use this mobile number when prompted. Reply STOP to opt out.`,
  );
  return ok(res, { id, sms });
});

// BI_SERVER_BLOCK_v414_LENDER_LOGIN_PROVISION_v1 — one-shot backfill: provision login rows
// for every already-active lender contact + primary lender contact missing one. Admin-only
// (router is admin-gated). Idempotent; safe to run repeatedly.
router.post("/admin/lenders/backfill-login", async (_req, res) => {
  const contacts = await pool.query<{ lender_id: string; full_name: string | null; email: string | null; phone_e164: string | null; role: string | null }>(
    `SELECT c.lender_id, c.full_name, c.email, c.phone_e164, c.role
       FROM bi_lender_contacts c JOIN bi_lenders l ON l.id = c.lender_id
      WHERE c.is_active = TRUE AND l.is_active = TRUE`,
  );
  for (const c of contacts.rows) await provisionLoginContact(c.lender_id, { phone: c.phone_e164, email: c.email, full_name: c.full_name, role: c.role });
  const primaries = await pool.query<{ id: string; contact_full_name: string | null; contact_email: string | null; contact_phone_e164: string | null }>(
    `SELECT id, contact_full_name, contact_email, contact_phone_e164 FROM bi_lenders WHERE is_active = TRUE`,
  );
  for (const l of primaries.rows) await provisionLoginContact(l.id, { phone: l.contact_phone_e164, email: l.contact_email, full_name: l.contact_full_name, role: "primary" });
  return ok(res, { backfilled: true, contacts_seen: contacts.rowCount ?? 0, lenders_seen: primaries.rowCount ?? 0 });
});
// BI_SERVER_BLOCK_v65_LENDER_API_KEY_MINT_v1 — staff mints/lists/revokes
// API keys for a given BI-lender. Secret is shown ONCE on creation, hashed
// at rest. Bearer auth on biLenderApiRoutes verifies via key_hash.
// BI_SERVER_BLOCK_v266_LENDER_ADMIN_FIXES_v1
// Show the wire prefix (key_prefix column, e.g. "bk_a1b2c3...") not
// a slice of the SHA-256 hash. The hash bytes are meaningless to the
// operator and don't match the secret they saved when minting.
router.get("/admin/lenders/:id/api-keys", async (req, res) => {
  const r = await pool.query(
    `SELECT id, key_prefix, is_active, last_used_at, created_at
       FROM bi_lender_api_keys
      WHERE lender_id = $1
      ORDER BY created_at DESC`,
    [req.params.id]
  );
  const items = r.rows.map((row: any) => ({
    id: row.id,
    prefix: typeof row.key_prefix === "string" ? row.key_prefix : "",
    is_active: row.is_active,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  }));
  return ok(res, { items });
});

router.post("/admin/lenders/:id/api-keys", async (req, res) => {
  const lenderId = req.params.id;
  const exists = await pool.query(`SELECT id FROM bi_lenders WHERE id = $1`, [lenderId]);
  if (exists.rowCount === 0) return badRequest(res, "lender not found");

  const prefix = "bk_" + crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(24).toString("hex");
  const wire = `${prefix}.${secret}`;
  const hash = crypto.createHash("sha256").update(wire).digest("hex");

  const r = await pool.query<{ id: string; created_at: string }>(
    `INSERT INTO bi_lender_api_keys (lender_id, key_hash, key_prefix, is_active)
     VALUES ($1, $2, $3, TRUE)
     RETURNING id, created_at`,
    [lenderId, hash, prefix]
  );
  return ok(res, {
    id: r.rows[0]!.id,
    created_at: r.rows[0]!.created_at,
    secret: wire,
    note: "Copy this key now. It cannot be retrieved later.",
  });
});

// BI_SERVER_BLOCK_v266_LENDER_ADMIN_FIXES_v1
// Live column is `is_active` (master schema 20260428). Old `active`
// column lives only in the duplicate CREATE TABLE in 2026_05_03 which
// is a no-op. Also set revoked_at so audit matches bulk revoke (see
// revokeLenderKeys helper earlier in this file).
// BI_SERVER_v784_LENDER_KEY_REVOKE - logic lives in services/lenderApiKeyRevoke.
router.post("/admin/lenders/:id/api-keys/:keyId/revoke", async (req, res) => {
  const result = await revokeLenderApiKey(req.params.id, req.params.keyId);
  return ok(res, { revoked: result === "revoked" });
});


// BI_SERVER_BLOCK_v235_LIVE_KEY_GATE_v1 — staff toggles live-key minting for a lender
// and notifies the lender via SMS.
router.post("/admin/lenders/:id/approve-live-keys", async (req, res) => {
  const id = req.params.id;
  const enabled = req.body?.enabled !== false; // default TRUE
  const r = await pool.query<{ contact_phone_e164: string | null; contact_full_name: string | null; company_name: string }>(
    `UPDATE bi_lenders SET live_keys_enabled = $1 WHERE id = $2
     RETURNING contact_phone_e164, contact_full_name, company_name`,
    [enabled, id],
  );
  if (!r.rows[0]) return badRequest(res, "lender not found");
  const row = r.rows[0];
  if (enabled && row.contact_phone_e164) {
    // BI_SERVER_LENDER_SANDBOX_LINK_v712 - the sandbox page is on boreal.insure, not boreal.financial.
    void sendBiSms(
      row.contact_phone_e164,
      `Boreal Risk: ${row.contact_full_name || "your lender account"} has been approved for LIVE API keys. ` +
      `Generate one at https://www.boreal.insure/lender/sandbox. Reply STOP to opt out.`,
    );
  }
  await pool.query(
    `INSERT INTO bi_activity (application_id, actor_type, event_type, summary, meta)
     VALUES (NULL, 'staff', $1, $2, $3::jsonb)`,
    [enabled ? "lender_live_approved" : "lender_live_revoked",
     `Live keys ${enabled ? "approved" : "revoked"} for ${row.company_name}`,
     JSON.stringify({ lender_id: id, enabled })],
  ).catch(() => {});
  return ok(res, { id, live_keys_enabled: enabled });
});



// BI_SERVER_BLOCK_v243_LENDER_USERS_v1
router.get("/admin/lenders/:id/contacts", async (req, res) => {
  const r = await pool.query(`SELECT id, lender_id, full_name, email, phone_e164, role, is_primary, is_active, last_login_at, created_at, updated_at FROM bi_lender_contacts WHERE lender_id = $1 ORDER BY is_primary DESC, created_at DESC`, [req.params.id]);
  return ok(res, { contacts: r.rows });
});

router.post("/admin/lenders/:id/contacts", async (req, res) => {
  const lender_id = req.params.id; const b:any = req.body ?? {};
  const full_name = String(b.full_name ?? "").trim(); const email = String(b.email ?? "").trim().toLowerCase(); const phone_e164 = String(b.phone_e164 ?? "").trim();
  const role = String(b.role ?? "").trim() || null; const is_primary = b.is_primary === true;
  if (!full_name) return badRequest(res, "full_name required"); if (!phone_e164) return badRequest(res, "phone_e164 required");
  const lr = await pool.query(`SELECT company_name FROM bi_lenders WHERE id=$1 LIMIT 1`, [lender_id]); if (!lr.rows[0]) return res.status(404).json({ error: "lender_not_found" });
  let contact_id: string;
  try { const r = await pool.query(`INSERT INTO bi_lender_contacts (lender_id, full_name, email, phone_e164, role, is_primary, is_active) VALUES ($1,$2,$3,$4,$5,$6,TRUE) RETURNING id`, [lender_id, full_name, email || null, phone_e164, role, is_primary]); contact_id = r.rows[0].id; }
  catch (err:any) { if (err?.code === '23505') return res.status(409).json({ error: 'phone_already_in_use' }); throw err; }
  await mirrorToContact({ source: 'lender_contact', full_name, email: email || undefined, phone_e164, company_name: lr.rows[0].company_name, lifecycle_stage: 'partner', extra_tags: [`lender:${lender_id}`, `lender_contact:${contact_id}`], }).catch(() => {});
  await provisionLoginContact(lender_id, { phone: phone_e164, email, full_name, role }); // BI_SERVER_BLOCK_v414_LENDER_LOGIN_PROVISION_v1
  const _sms = await sendBiSms(phone_e164, `Boreal Risk: Hi ${full_name.split(/\s+/)[0]}, you've been added as a contact for ${lr.rows[0].company_name}. Sign in to submit applications: https://www.boreal.insure/lender/login. Use this number when prompted. Reply STOP to opt out.`);
  return ok(res, { id: contact_id, sms: _sms });
});

// BI_SERVER_BLOCK_v277_LENDER_CONTACT_DELETE_RESEND_v1
// Soft-delete a lender contact. is_active=FALSE removes their login
// access on the next OTP attempt (biLenderApiRoutes filters
// is_active=TRUE in the lookup). updated_at is bumped for audit.
router.delete("/admin/lenders/:id/contacts/:contactId", async (req, res) => {
  const lenderId = req.params.id;
  const contactId = req.params.contactId;
  const r = await pool.query<{ id: string }>(
    `UPDATE bi_lender_contacts
        SET is_active = FALSE, updated_at = NOW()
      WHERE id = $1 AND lender_id = $2 AND is_active = TRUE
    RETURNING id`,
    [contactId, lenderId]
  );
  if (r.rowCount === 0) {
    return res.status(404).json({ error: "contact_not_found_or_already_inactive" });
  }
  return ok(res, { deactivated: true });
});

// BI_SERVER_BLOCK_v277_LENDER_CONTACT_DELETE_RESEND_v1
// Resend the welcome SMS that the POST handler fires on contact
// creation. Useful when the lender lost the original message or
// didn't receive it. Phone must still be on an active contact.
router.post("/admin/lenders/:id/contacts/:contactId/resend-invite", async (req, res) => {
  const lenderId = req.params.id;
  const contactId = req.params.contactId;
  const r = await pool.query<{ full_name: string; phone_e164: string; company_name: string }>(
    `SELECT c.full_name, c.phone_e164, l.company_name
       FROM bi_lender_contacts c
       JOIN bi_lenders l ON l.id = c.lender_id
      WHERE c.id = $1 AND c.lender_id = $2 AND c.is_active = TRUE
      LIMIT 1`,
    [contactId, lenderId]
  );
  const row = r.rows[0];
  if (!row) {
    return res.status(404).json({ error: "contact_not_found_or_inactive" });
  }
  const firstName = row.full_name.split(/\s+/)[0] || row.full_name;
  // BI_SERVER_BLOCK_v414_LENDER_LOGIN_PROVISION_v1 — return the real send result (was hardcoded sent:true).
  const sms = await sendBiSms(
    row.phone_e164,
    `Boreal Risk: Hi ${firstName}, you've been added as a contact for ${row.company_name}. Sign in to submit applications: https://www.boreal.insure/lender/login. Use this number when prompted. Reply STOP to opt out.`,
  );
  return ok(res, sms);
});

// BF_BLOCK_v416_PURGE_DEMO_APPS_v1 — hard-delete demo/test BI applications.
// Admin-only. FK CASCADE on bi_applications children (bi_documents,
// bi_activity, etc.) cleans up automatically. Targets apps flagged is_demo
// OR belonging to a demo/test lender (lender is_demo flag, or company_name
// containing 'demo'/'test'). Lenders are NOT touched
// (Todd ruling 2026-06-01: delete demo/test APPS only).
router.post("/admin/apps/purge-demo", async (req, res) => {
  const role = String(((req as any).user?.role) ?? "").toLowerCase();
  if (role !== "admin") {
    return res.status(403).json({ ok: false, error: "forbidden", message: "Only Admin may purge demo data." });
  }
  try {
    const r = await pool.query<{ id: string }>(
      `DELETE FROM bi_applications a
        WHERE COALESCE(a.is_demo, FALSE) = TRUE
           OR a.lender_id IN (
                SELECT id FROM bi_lenders
                 WHERE COALESCE(is_demo, FALSE) = TRUE
                    OR company_name ILIKE '%demo%'
                    OR company_name ILIKE '%test%'
              )
        RETURNING a.id`
    );
    return res.status(200).json({ ok: true, deleted: r.rowCount ?? 0, ids: r.rows.map((x) => x.id) });
  } catch (err) {
    logger.error({ err }, "purge demo apps failed");
    return res.status(500).json({ ok: false, error: "purge_failed" });
  }
});

export default router;
