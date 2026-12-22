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
import { connectionCount, importConnections } from "../services/linkedin/connections"; // BI_SERVER_LI_CONNECTIONS_v1
import { OUTCOMES, cleanGraph, cleanSteps, defaultGraph, enroll, listSequences, markAccepted, markReplied, markStep, myProfile, pendingAccepts, saveMyProfile, perDay, INVITES_MAX, searchKey, sequenceForSearch, session, todaySummary } from "../services/linkedin/sequences"; // BI_SERVER_LINKEDIN_SEQUENCES_v1 BI_SERVER_LI_IF_THEN_v1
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
const me = (req: Request) => ({ id: userKey(req), name: myName(req) });
// BI_SERVER_LI_CONNECTIONS_v1 - a sequence's own invitations a day (blank = no cap of its own), 0 to 20.
const invitesCap = (v: unknown) => (v === null || v === undefined || v === "" ? null : Math.max(0, Math.min(INVITES_MAX, Math.floor(Number(v) || 0)))); // BI_SERVER_LI_HIGHER_LIMITS_v1
// The flow from the builder (an if/then graph), or the older straight-line steps.
const flowOf = (b: any) => (b?.graph !== undefined ? cleanGraph(b.graph) : b?.steps !== undefined ? cleanSteps(b.steps) : null);
const searchOf = (v: unknown) => { const t = String(v ?? "").trim(); if (!t) return { ok: true as const, url: null }; return searchKey(t) ? { ok: true as const, url: t.slice(0, 2000) } : { ok: false as const }; };
biLinkedInConnectRouter.get("/linkedin-connect/sequences/default-graph", (_req, res) => { res.json({ ok: true, data: defaultGraph() }); });
biLinkedInConnectRouter.post("/linkedin-connect/sequences", wrapSeq(async (req, res) => {
  const name = String(req.body?.name ?? "").trim().slice(0, 120);
  if (!name) return res.status(400).json({ ok: false, error: "name_required", message: "Give the sequence a name." });
  const fl = flowOf(req.body) ?? cleanGraph(defaultGraph());
  if (!fl.ok) return res.status(400).json({ ok: false, error: "bad_steps", message: fl.message, node: (fl as any).node ?? null });
  const sr = searchOf(req.body?.search_url);
  if (!sr.ok) return res.status(400).json({ ok: false, error: "bad_search", message: "That isn't a Sales Navigator search link (linkedin.com/sales/search/...)." });
  const team = [{ id: userKey(req), name: (await myProfile(pool as any, me(req))).name }].filter((t) => t.id);
  const r = await pool.query(`INSERT INTO bi_li_sequences (name, daily_limit, steps, invite_step, graph, search_url, team, created_by, connected_only, invites_per_day)
                              VALUES ($1, $2, '[]'::jsonb, 0, $3::jsonb, $4, $5::jsonb, $6, $7, $8) RETURNING id::text`,
    [name, perDay(req.body?.daily_limit), JSON.stringify(fl.graph), sr.url, JSON.stringify(team), userKey(req), !!(fl.graph as any).connected_only, invitesCap(req.body?.invites_per_day)]);
  res.status(201).json({ ok: true, data: { id: r.rows[0].id } });
}));
biLinkedInConnectRouter.patch("/linkedin-connect/sequences/:id", wrapSeq(async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const b = req.body ?? {};
  let graph: string | null = null;
  const fl = flowOf(b);
  if (fl) { if (!fl.ok) return res.status(400).json({ ok: false, error: "bad_steps", message: fl.message, node: (fl as any).node ?? null }); graph = JSON.stringify(fl.graph); }
  const status = b.status === undefined ? null : ["active", "paused", "archived"].includes(String(b.status)) ? String(b.status) : "";
  if (status === "") return res.status(400).json({ ok: false, error: "bad_status" });
  let search: string | null = null, setSearch = false;
  if (b.search_url !== undefined) { const sr = searchOf(b.search_url); if (!sr.ok) return res.status(400).json({ ok: false, error: "bad_search", message: "That isn't a Sales Navigator search link (linkedin.com/sales/search/...)." }); search = sr.url; setSearch = true; }
  const r = await pool.query(
    `UPDATE bi_li_sequences SET name = coalesce($2, name), daily_limit = coalesce($3, daily_limit), graph = coalesce($4::jsonb, graph),
            status = coalesce($5, status), search_url = CASE WHEN $7 THEN $6 ELSE search_url END,
            connected_only = CASE WHEN $4::jsonb IS NULL THEN connected_only ELSE coalesce(($4::jsonb->>'connected_only')::boolean, false) END,
            invites_per_day = CASE WHEN $9 THEN $8 ELSE invites_per_day END, updated_at = now() WHERE id = $1::uuid RETURNING id`,
    [id, b.name ? String(b.name).trim().slice(0, 120) : null, b.daily_limit === undefined ? null : perDay(b.daily_limit), graph, status, search, setSearch,
     invitesCap(b.invites_per_day), b.invites_per_day !== undefined]);
  if (!r.rowCount) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true });
}));
// BI_SERVER_LI_CONNECTIONS_v1 - import my LinkedIn connections export (in batches of up to 1,000 rows), optionally
// straight into a "my connections" sequence.
biLinkedInConnectRouter.post("/linkedin-connect/connections/import", async (req: Request, res: Response) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!rows.length) return res.status(400).json({ ok: false, error: "nobody", message: "No connections were read from that file." });
  try {
    const out = await importConnections(pool as any, rows, me(req));
    let enrolled = 0;
    const seq = String(req.body?.sequence_id ?? "");
    if (UUID.test(seq) && out.contact_ids.length) enrolled = await enroll(pool as any, seq, { me: me(req), contactIds: out.contact_ids, limit: out.contact_ids.length });
    const { contact_ids: _ids, ...rest } = out;
    res.json({ ok: true, data: { ...rest, enrolled } });
  } catch (err: any) {
    if (err?.status === 400) return res.status(400).json({ ok: false, error: "bad_import", message: err.message });
    logger.warn({ err: String(err) }, "linkedin_connections_import_failed"); res.status(500).json({ ok: false, error: "import_failed" });
  }
});
biLinkedInConnectRouter.get("/linkedin-connect/connections/count", wrapSeq(async (req, res) => { res.json({ ok: true, data: { count: await connectionCount(pool as any, me(req)) } }); }));
// BI_SERVER_LI_MY_LIMITS_v1 - my own name and daily limits.
biLinkedInConnectRouter.get("/linkedin-connect/me", wrapSeq(async (req, res) => { res.json({ ok: true, data: await myProfile(pool as any, me(req)) }); }));
biLinkedInConnectRouter.put("/linkedin-connect/me", wrapSeq(async (req, res) => {
  const r = await saveMyProfile(pool as any, me(req), req.body ?? {});
  if (!r) return res.status(400).json({ ok: false, error: "no_user" });
  res.json({ ok: true, data: r });
}));
// Team: Todd and Andrew both join a sequence; each person in it is then worked by one of them only.
biLinkedInConnectRouter.post("/linkedin-connect/sequences/:id/team", wrapSeq(async (req, res) => {
  // BI_SERVER_LI_TEAM_FOR_STAFF_v1 (Todd 2026-12-20) - an admin can add or remove another staff member.
  const forUser = String(req.body?.for_user_id ?? "").trim();
  if (forUser && String((req as any).user?.role ?? "").toLowerCase() !== "admin") return res.status(403).json({ ok: false, error: "admin_only" });
  if (forUser && !UUID.test(forUser)) return res.status(400).json({ ok: false, error: "bad_user" });
  const id = String(req.params.id), uid = forUser || userKey(req);
  if (!UUID.test(id) || !uid) return res.status(404).json({ ok: false, error: "not_found" });
  const join = req.body?.join !== false;
  const memberName = forUser ? (String(req.body?.for_user_name ?? "").trim().slice(0, 120) || null) : (await myProfile(pool as any, me(req))).name;
  const r = await pool.query(
    `UPDATE bi_li_sequences SET team = CASE WHEN $3 THEN
              (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM jsonb_array_elements(team) t WHERE t->>'id' <> $2) || jsonb_build_array(jsonb_build_object('id', $2::text, 'name', $4::text))
            ELSE (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM jsonb_array_elements(team) t WHERE t->>'id' <> $2) END,
            updated_at = now() WHERE id = $1::uuid RETURNING team`, [id, uid, join, memberName]);
  if (!r.rowCount) return res.status(404).json({ ok: false, error: "not_found" });
  // Leaving hands back the people not yet invited, so the rest of the team picks them up.
  if (!join) await pool.query(`UPDATE bi_li_enrollments SET assigned_to = NULL, assigned_name = NULL WHERE sequence_id = $1::uuid AND assigned_to = $2 AND step = 0`, [id, uid]);
  // Joining shares out the people nobody has touched yet, so the new member gets their half straight away.
  if (join) await pool.query(`UPDATE bi_li_enrollments SET assigned_to = NULL, assigned_name = NULL WHERE sequence_id = $1::uuid AND status = 'active' AND step = 0`, [id]);
  res.json({ ok: true, data: { team: r.rows[0].team } });
}));
biLinkedInConnectRouter.post("/linkedin-connect/sequences/:id/enroll", wrapSeq(async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const added = await enroll(pool as any, id, { me: me(req), audience: String(req.body?.audience ?? "lenders"), contactIds: Array.isArray(req.body?.contact_ids) ? req.body.contact_ids.map(String) : undefined, limit: Number(req.body?.limit) || undefined });
  res.json({ ok: true, data: { added } });
}));
biLinkedInConnectRouter.get("/linkedin-connect/today", wrapSeq(async (req, res) => { res.json({ ok: true, data: await todaySummary(pool as any, me(req)) }); })); // BI_SERVER_LI_TODAY_v1
biLinkedInConnectRouter.get("/linkedin-connect/session", wrapSeq(async (req, res) => {
  res.json({ ok: true, data: await session(pool as any, { me: me(req), take: Number(req.query.take) || undefined }) });
}));
biLinkedInConnectRouter.post("/linkedin-connect/session/:enrollmentId", wrapSeq(async (req, res) => {
  const id = String(req.params.enrollmentId);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const outcome = String(req.body?.outcome ?? "");
  if (!(OUTCOMES as readonly string[]).includes(outcome)) return res.status(400).json({ ok: false, error: "bad_outcome" });
  const url = req.body?.linkedin_url ? normalizeLinkedInUrl(req.body.linkedin_url) : null; // a search-page link is simply left out
  const r = await markStep(pool as any, id, outcome as any, me(req), url);
  if (!r) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true, data: r });
}));
biLinkedInConnectRouter.get("/linkedin-connect/pending-accepts", wrapSeq(async (req, res) => { res.json({ ok: true, data: await pendingAccepts(pool as any, me(req)) }); }));
biLinkedInConnectRouter.post("/linkedin-connect/pending-accepts/:enrollmentId", wrapSeq(async (req, res) => {
  const id = String(req.params.enrollmentId);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const r = await markAccepted(pool as any, id, me(req));
  if (!r) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true });
}));
biLinkedInConnectRouter.post("/linkedin-connect/enrollments/:enrollmentId/replied", wrapSeq(async (req, res) => {
  const id = String(req.params.enrollmentId);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const r = await markReplied(pool as any, id, me(req));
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
    // BI_SERVER_LI_IF_THEN_v1 - the page's own search link picks the sequence when one was set up with that search.
    let seq = String(req.body?.sequence_id ?? "");
    if (!UUID.test(seq)) seq = (await sequenceForSearch(pool as any, req.body?.page_url)) ?? "";
    if (UUID.test(seq) && out.contact_ids.length) enrolled = await enroll(pool as any, seq, { contactIds: out.contact_ids, limit: out.contact_ids.length, source: "sales_navigator" });
    res.json({ ok: true, data: { ...out, enrolled, sequence_id: UUID.test(seq) ? seq : null } });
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
