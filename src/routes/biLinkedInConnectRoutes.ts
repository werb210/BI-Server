// BI_SERVER_LINKEDIN_CONNECT_v1 (Todd 2026-12-09)
// Staff (mounted behind requireAuth):
//   GET  /api/v1/bi/linkedin-connect/queue?no_email=1&limit=   today's PGI contacts to invite (lenders and banks first)
//   POST /api/v1/bi/linkedin-connect/contacts/:id/status       { status: invited|connected|skipped|null, linkedin_url? }
//                                                               connected -> { message } to paste into LinkedIn
//   GET  /api/v1/bi/linkedin-connect/wording   PUT { note, message }
//   POST /api/v1/bi/linkedin-connect/capture   { url, name, headline, title, company, location } - "Save to Boreal CRM" (BI_SERVER_LINKEDIN_CAPTURE_v1)
// Service (BF service JWT, mounted before staff auth):
//   GET  /api/v1/bi/linkedin/lender-companies   lender and bank organizations for BF-Server's LinkedIn company audience
import express, { type Request, type Response } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { verifyServiceToken } from "../platform/serviceTokens";
import { requireStaffUser } from "../middleware/requireStaffUser";
import { saveCapture } from "../services/linkedin/capture";
import { STATUSES, connectWording, dailyQueue, lenderCompanies, normalizeLinkedInUrl, saveConnectWording, setLinkedInStatus } from "../services/linkedin/connectQueue";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const userKey = (req: Request) => { const u = (req as any).user ?? {}; const v = String(u.id ?? u.userId ?? u.sub ?? u.email ?? "").slice(0, 120); return v || null; };
const myName = (req: Request) => { const u = (req as any).user ?? {}; return String(u.name ?? [u.first_name, u.last_name].filter(Boolean).join(" ") ?? "").trim().slice(0, 120) || null; };

export const biLinkedInConnectRouter = express.Router();
biLinkedInConnectRouter.use("/linkedin-connect", requireStaffUser); // staff only

biLinkedInConnectRouter.get("/linkedin-connect/queue", async (req: Request, res: Response) => {
  try {
    const data = await dailyQueue(pool as any, { userKey: userKey(req), noEmail: req.query.no_email === "1", limit: Number(req.query.limit) || undefined, myName: myName(req) });
    res.json({ ok: true, data });
  } catch (err) { logger.warn({ err }, "linkedin_queue_failed"); res.status(500).json({ ok: false, error: "queue_failed" }); }
});

biLinkedInConnectRouter.post("/linkedin-connect/contacts/:id/status", async (req: Request, res: Response) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "bad_id" });
  const raw = req.body?.status;
  const status = raw === null || raw === "" ? null : String(raw);
  if (status !== null && !(STATUSES as readonly string[]).includes(status)) return res.status(400).json({ ok: false, error: "bad_status", message: "Status must be invited, connected or skipped." });
  let url: string | null = null;
  if (req.body?.linkedin_url) {
    url = normalizeLinkedInUrl(req.body.linkedin_url);
    if (!url) return res.status(400).json({ ok: false, error: "bad_url", message: "That is not a LinkedIn profile link (linkedin.com/in/...)." });
  }
  try {
    const row = await setLinkedInStatus(pool as any, id, status as any, userKey(req), url, myName(req));
    if (!row) return res.status(404).json({ ok: false, error: "not_found" });
    res.json({ ok: true, data: row });
  } catch (err) { logger.warn({ err }, "linkedin_status_failed"); res.status(500).json({ ok: false, error: "status_failed" }); }
});

biLinkedInConnectRouter.get("/linkedin-connect/wording", async (_req: Request, res: Response) => {
  res.json({ ok: true, data: await connectWording(pool as any) });
});

biLinkedInConnectRouter.put("/linkedin-connect/wording", async (req: Request, res: Response) => {
  try { res.json({ ok: true, data: await saveConnectWording(pool as any, req.body ?? {}, userKey(req)) }); }
  catch (err: any) {
    if (err?.status === 400) return res.status(400).json({ ok: false, error: "bad_wording", message: err.message });
    logger.warn({ err }, "linkedin_wording_failed"); res.status(500).json({ ok: false, error: "wording_failed" });
  }
});

biLinkedInConnectRouter.post("/linkedin-connect/capture", async (req: Request, res: Response) => {
  try { res.json({ ok: true, data: await saveCapture(pool as any, req.body ?? {}, { id: userKey(req), name: myName(req) }) }); }
  catch (err: any) {
    if (err?.status === 400) return res.status(400).json({ ok: false, error: "bad_capture", message: err.message });
    logger.warn({ err }, "linkedin_capture_failed"); res.status(500).json({ ok: false, error: "capture_failed" });
  }
});

export const biLinkedInServiceRouter = express.Router();
biLinkedInServiceRouter.get("/linkedin/lender-companies", async (req: Request, res: Response) => {
  const m = (req.header("authorization") || "").match(/^Bearer\s+(.+)$/i);
  const p = m ? (verifyServiceToken(m[1]!) as { kind?: string; source?: string } | null) : null;
  if (!(p?.kind === "service" && p?.source)) return res.status(401).json({ ok: false, error: "UNAUTHORIZED" });
  try { res.json({ ok: true, companies: await lenderCompanies(pool as any) }); }
  catch (err) { logger.warn({ err }, "lender_companies_failed"); res.status(500).json({ ok: false, error: "failed" }); }
});
