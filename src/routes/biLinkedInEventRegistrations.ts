// BI_SERVER_MARKETING_EVENTS_LINKEDIN_v1 (Todd 2026-12-08)
// POST /api/v1/bi/marketing-events/linkedin-registrations/from-bf
// BF-Server reads LinkedIn event registrations (Lead Sync, event leads) and sends each one here. The person is added to
// the BI marketing event published as that LinkedIn event (bi_marketing_events.linkedin_event_id), as a real
// bi_contact, with audience "other" until staff say whether they are a lender, bank or broker (only lenders and banks
// go on the PGI register). Auth: the BF service JWT ({kind:"service",source}), as in biCompaniesFromBfRoutes.
import express, { type Request, type Response } from "express";
import { verifyServiceToken } from "../platform/serviceTokens";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { addDays, contactFor, dateOrNull } from "../services/marketingEvents/events";
import { syncRegister } from "../services/pgiRegister/register";
import { takeAdLead } from "../services/linkedin/adLeads"; // BI_SERVER_LINKEDIN_AD_LEADS_v1

const router = express.Router();

function serviceOk(req: Request): boolean {
  const m = (req.header("authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const p = verifyServiceToken(m[1]) as { kind?: string; source?: string } | null;
  return p?.kind === "service" && !!p?.source;
}

router.post("/marketing-events/linkedin-registrations/from-bf", async (req: Request, res: Response) => {
  if (!serviceOk(req)) return res.status(401).json({ ok: false, error: "UNAUTHORIZED" });
  const b = req.body ?? {};
  const linkedinId = typeof b.linkedin_event_id === "string" ? b.linkedin_event_id.trim() : "";
  if (!/^\d{1,30}$/.test(linkedinId)) return res.status(400).json({ ok: false, error: "linkedin_event_id_required" });
  try {
    const ev = await pool.query(
      `SELECT id::text, coalesce(ends_on, starts_on, current_date)::text AS d FROM bi_marketing_events WHERE linkedin_event_id = $1 LIMIT 1`,
      [linkedinId],
    );
    if (!ev.rows[0]) return res.json({ ok: true, matched: false });
    const eventId = String(ev.rows[0].id);
    const r = await contactFor(pool as any, b.person ?? {}, "other");
    if ("problem" in r) return res.status(400).json({ ok: false, error: "person", message: r.problem });
    const followUp = dateOrNull(b.follow_up_on) ?? addDays(String(ev.rows[0].d).slice(0, 10), 2);
    await pool.query(
      `INSERT INTO bi_marketing_event_contacts (event_id, contact_id, audience, notes, follow_up_on, added_by)
       VALUES ($1::uuid, $2::uuid, 'other', 'Registered on LinkedIn', $3::date, 'LinkedIn')
       ON CONFLICT (event_id, contact_id) DO NOTHING`,
      [eventId, r.id, followUp],
    );
    await syncRegister(pool as any);
    return res.json({ ok: true, matched: true, event_id: eventId, contact_id: r.id, contact_created: r.created });
  } catch (err) {
    logger.warn({ err, linkedinId }, "linkedin_event_registration_failed");
    return res.status(500).json({ ok: false, error: "registration_failed" });
  }
});

// BI_SERVER_LINKEDIN_AD_LEADS_v1 - POST /api/v1/bi/linkedin-leads/from-bf: a Boreal Risk Management ad lead form.
router.post("/linkedin-leads/from-bf", async (req: Request, res: Response) => {
  if (!serviceOk(req)) return res.status(401).json({ ok: false, error: "UNAUTHORIZED" });
  try {
    const r = await takeAdLead(pool as any, req.body?.person ?? {});
    if ("problem" in r) return res.status(400).json({ ok: false, error: "person", message: r.problem });
    if (r.audience === "lender") await syncRegister(pool as any).catch((err) => logger.warn({ err }, "linkedin_ad_lead_register_sync_failed"));
    return res.json({ ok: true, contact_id: r.id, contact_created: r.created, audience: r.audience });
  } catch (err) {
    logger.warn({ err }, "linkedin_ad_lead_failed");
    return res.status(500).json({ ok: false, error: "lead_failed" });
  }
});

export default router;
