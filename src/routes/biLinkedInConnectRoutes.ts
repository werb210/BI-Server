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
import { saveCapture, saveCaptureList } from "../services/linkedin/capture";
import { OUTCOMES, cleanSteps, enroll, listSequences, markAccepted, markStep, pendingAccepts, perDay, session } from "../services/linkedin/sequences"; // BI_SERVER_LINKEDIN_SEQUENCES_v1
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

// BI_SERVER_LINKEDIN_SEQUENCES_v1 (Todd 2026-12-13) - LinkedFusion-style sequences, done by a person in the session screen.
const wrapSeq = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try { await fn(req, res); } catch (err) { logger.warn({ err: String(err) }, "linkedin_sequences_failed"); res.status(500).json({ ok: false, error: "sequences_failed" }); }
};
biLinkedInConnectRouter.get("/linkedin-connect/sequences", wrapSeq(async (_req, res) => { res.json({ ok: true, data: await listSequences(pool as any) }); }));
biLinkedInConnectRouter.post("/linkedin-connect/sequences", wrapSeq(async (req, res) => {
  const name = String(req.body?.name ?? "").trim().slice(0, 120);
  if (!name) return res.status(400).json({ ok: false, error: "name_required", message: "Give the sequence a name." });
  const st = cleanSteps(req.body?.steps);
  if (!st.ok) return res.status(400).json({ ok: false, error: "bad_steps", message: st.message });
  const r = await pool.query(`INSERT INTO bi_li_sequences (name, daily_limit, steps, invite_step, created_by) VALUES ($1, $2, $3::jsonb, $4, $5) RETURNING id::text`,
    [name, perDay(req.body?.daily_limit), JSON.stringify(st.steps), st.invite_step, userKey(req)]);
  res.status(201).json({ ok: true, data: { id: r.rows[0].id } });
}));
biLinkedInConnectRouter.patch("/linkedin-connect/sequences/:id", wrapSeq(async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const b = req.body ?? {};
  let steps: string | null = null, inviteStep: number | null = null;
  if (b.steps !== undefined) { const st = cleanSteps(b.steps); if (!st.ok) return res.status(400).json({ ok: false, error: "bad_steps", message: st.message }); steps = JSON.stringify(st.steps); inviteStep = st.invite_step; }
  const status = b.status === undefined ? null : ["active", "paused", "archived"].includes(String(b.status)) ? String(b.status) : "";
  if (status === "") return res.status(400).json({ ok: false, error: "bad_status" });
  const r = await pool.query(
    `UPDATE bi_li_sequences SET name = coalesce($2, name), daily_limit = coalesce($3, daily_limit), steps = coalesce($4::jsonb, steps),
            status = coalesce($5, status), invite_step = coalesce($6, invite_step), updated_at = now() WHERE id = $1::uuid RETURNING id`,
    [id, b.name ? String(b.name).trim().slice(0, 120) : null, b.daily_limit === undefined ? null : perDay(b.daily_limit), steps, status, inviteStep]);
  if (!r.rowCount) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true });
}));
biLinkedInConnectRouter.post("/linkedin-connect/sequences/:id/enroll", wrapSeq(async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const added = await enroll(pool as any, id, { audience: String(req.body?.audience ?? "lenders"), contactIds: Array.isArray(req.body?.contact_ids) ? req.body.contact_ids.map(String) : undefined, limit: Number(req.body?.limit) || undefined });
  res.json({ ok: true, data: { added } });
}));
biLinkedInConnectRouter.get("/linkedin-connect/session", wrapSeq(async (req, res) => {
  res.json({ ok: true, data: await session(pool as any, { myName: myName(req), take: Number(req.query.take) || undefined }) });
}));
biLinkedInConnectRouter.post("/linkedin-connect/session/:enrollmentId", wrapSeq(async (req, res) => {
  const id = String(req.params.enrollmentId);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const outcome = String(req.body?.outcome ?? "");
  if (!(OUTCOMES as readonly string[]).includes(outcome)) return res.status(400).json({ ok: false, error: "bad_outcome" });
  const url = req.body?.linkedin_url ? normalizeLinkedInUrl(req.body.linkedin_url) : null; // a search-page link is simply left out
  const r = await markStep(pool as any, id, outcome as any, userKey(req), url);
  if (!r) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true, data: r });
}));
biLinkedInConnectRouter.get("/linkedin-connect/pending-accepts", wrapSeq(async (_req, res) => { res.json({ ok: true, data: await pendingAccepts(pool as any) }); }));
biLinkedInConnectRouter.post("/linkedin-connect/pending-accepts/:enrollmentId", wrapSeq(async (req, res) => {
  const id = String(req.params.enrollmentId);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const r = await markAccepted(pool as any, id, userKey(req));
  if (!r) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true });
}));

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

// BI_SERVER_SALESNAV_CAPTURE_v1 - a Sales Navigator results page: { people: [...], sequence_id? }.
biLinkedInConnectRouter.post("/linkedin-connect/capture-list", async (req: Request, res: Response) => {
  const people = Array.isArray(req.body?.people) ? req.body.people : [];
  if (!people.length) return res.status(400).json({ ok: false, error: "nobody", message: "No people were read from that page." });
  try {
    const out = await saveCaptureList(pool as any, people, { id: userKey(req), name: myName(req) });
    let enrolled = 0;
    const seq = String(req.body?.sequence_id ?? "");
    if (UUID.test(seq) && out.contact_ids.length) enrolled = await enroll(pool as any, seq, { contactIds: out.contact_ids, limit: out.contact_ids.length });
    res.json({ ok: true, data: { ...out, enrolled } });
  } catch (err) { logger.warn({ err: String(err) }, "linkedin_capture_list_failed"); res.status(500).json({ ok: false, error: "capture_failed" }); }
});

export const biLinkedInServiceRouter = express.Router();
biLinkedInServiceRouter.get("/linkedin/lender-companies", async (req: Request, res: Response) => {
  const m = (req.header("authorization") || "").match(/^Bearer\s+(.+)$/i);
  const p = m ? (verifyServiceToken(m[1]!) as { kind?: string; source?: string } | null) : null;
  if (!(p?.kind === "service" && p?.source)) return res.status(401).json({ ok: false, error: "UNAUTHORIZED" });
  try { res.json({ ok: true, companies: await lenderCompanies(pool as any) }); }
  catch (err) { logger.warn({ err }, "lender_companies_failed"); res.status(500).json({ ok: false, error: "failed" }); }
});
