// BI_PGI_ALIGNMENT_v56 - public contact form -> CRM + staff SMS.
import { Router } from "express";
import { pool } from "../db";
import { ok, badRequest } from "../utils/apiResponse";
import { mirrorToContact } from "../services/crmMirrorService";
import { notifyStaff, staffAlertAllowed } from "../services/staffNotifyService";
import { logger } from "../platform/logger";
import { ipRateLimit, clientIpKey } from "../lib/ipRateLimit"; // BI_SERVER_v789_PUBLIC_RATE_LIMITS
import { normalizeE164 } from "../util/phoneE164";
import { creditLeadToRep } from "./biFieldRepRoutes";

const router = Router();
export const US_LENDERS_QUICK_SOURCE = "us_lenders_quick";
// BI_SERVER_PGICOVER_WORDING_v1 (Todd 2026-12-03) - US loan brokers only join a list for now. The tag does not start with
// "broker", so list members are not put into the broker email flows.
export const US_BROKER_LIST_SOURCE = "us_broker_list";
export const US_BROKER_LIST_TAG = "pgi_broker_list_us";

// BI_SERVER_v789_PUBLIC_RATE_LIMITS - 5 per minute and 30 per day per client
// IP. Attached to the route only: this router is mounted at "/api/v1".
export const leadMinuteLimiter = ipRateLimit({ windowMs: 60 * 1000, limit: 5 });
export const leadDayLimiter = ipRateLimit({ windowMs: 24 * 60 * 60 * 1000, limit: 30 });

router.post("/crm/lead", leadMinuteLimiter, leadDayLimiter, async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  let name = String(b.name ?? "").trim();
  const email = String(b.email ?? "").trim();
  const phone = String(b.phone ?? "").trim();
  const company = String(b.company ?? "").trim() || null;
  // BI_SERVER_US_LENDERS_QUICK - the US banks and brokers page is handed out by QR code at events, where nobody fills
  // in a long form: it may send just an email address or a mobile number. Every other form still sends all three.
  const brokerList = b.source === US_BROKER_LIST_SOURCE;
  const quick = b.source === US_LENDERS_QUICK_SOURCE || brokerList;
  if (quick ? !email && !phone : !name || !email || !phone) return badRequest(res, quick ? "email or phone required" : "name, email, and phone required");
  if (quick && !name) name = email || phone;
  const smsConsent = b.sms_consent === true && Boolean(phone);
  const tags = brokerList ? ["contact_form", US_BROKER_LIST_TAG] : quick ? ["contact_form", "us_lenders"] : ["contact_form"];
  if (smsConsent) tags.push("sms_consent");
  try {
    const result = await mirrorToContact({ source: "applicant", full_name: name, email: email || null, phone_e164: phone || null, company_name: company, lifecycle_stage: "lead", extra_tags: tags });
    await pool.query(
      `INSERT INTO bi_activity (application_id, actor_type, event_type, summary, meta) VALUES (NULL, 'system', 'contact_form_submitted', 'Contact form submission', $1::jsonb)`,
      [JSON.stringify({ contact_id: result.contact_id, name, email, phone, company, source: String(b.source ?? "") || null,
        ...(smsConsent ? { sms_consent: true, sms_consent_text: String(b.sms_consent_text ?? "").slice(0, 600), sms_consent_at: new Date().toISOString() } : {}) })],
    );
    // BI_SERVER_FIELD_REPS_v1 - a lead that arrived through a rep's QR code or link is credited to that rep.
    if (b.rep) void creditLeadToRep(b.rep, { name, email, phone, company: company ?? undefined, audience: b.audience });
    // BI_SERVER_v789_STAFF_ALERT_THROTTLE - one staff text per sender phone / IP per 10 minutes.
    const senderPhone = normalizeE164(phone) || phone.replace(/\D/g, "");
    if (staffAlertAllowed([`phone:${senderPhone}`, `ip:${clientIpKey(req)}`])) {
      void notifyStaff("contact_form", `New BI contact: ${name} (${phone || email}) - ${company || "no company"}`).catch((err) => logger.error({ err }, "notify failed"));
    } else {
      logger.info({ route: "crm/lead" }, "staff alert throttled");
    }
    return ok(res, { received: true });
  } catch (err) {
    logger.error({ err }, "contact form failed");
    return badRequest(res, "submission failed");
  }
});

export default router;
