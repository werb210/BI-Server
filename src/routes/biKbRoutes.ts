// BI_SERVER_PGI_KB_v1 (Todd 2026-12-17) - the US PGI knowledge base.
// Public (mounted at /api/v1/bi):
//   GET  /public/kb                 the approved answers (no names)
//   POST /public/kb/questions       { question, role, name?, email?, firm?, notify?, website (trap) }
// Staff (mounted at /api/v1/bi behind requireAuth):
//   GET  /kb/review                 every question with its status, and the settings
//   POST /kb/questions              { question, answer, category } staff add an answer directly (approved)
//   POST /kb/questions/:id/approve  { question?, answer, category?, publish? }
//   POST /kb/questions/:id/send-back { note }
//   POST /kb/questions/:id/reject
//   PATCH /kb/questions/:id         { question?, answer?, category?, published? } edit a published answer
//   GET/PUT /kb/settings            who gets the questions email, who is copied, reply-to, who gets approved answers
//   POST /kb/send-now               send waiting questions now instead of waiting for the next 20-minute run
import express, { type Request, type Response } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { ipRateLimit } from "../lib/ipRateLimit";
import { sendBiMarketingEmail } from "../services/biSendgridService";
import {
  CATEGORIES, approve, ask, askProblems, publishedAnswers, reviewList, runBatch, saveSettings, sendBack, settings, type Db, type Mail,
} from "../services/kb/kb";

const db = () => pool as unknown as Db;
const mail: Mail = (m) => sendBiMarketingEmail(m as any);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const who = (req: Request) => String((req as any).user?.name ?? (req as any).user?.email ?? "Staff");
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => {
  fn(req, res).catch((err) => {
    const status = Number((err as any)?.status) || 500;
    logger.error({ err: (err as Error)?.message, path: req.path }, "bi.kb.failed");
    if (!res.headersSent) res.status(status).json({ ok: false, error: status === 500 ? "internal_error" : (err as Error).message });
  });
};

export const kbPublicRouter = express.Router();
const readLimiter = ipRateLimit({ windowMs: 60 * 1000, limit: 60 });
const askLimiter = ipRateLimit({ windowMs: 60 * 60 * 1000, limit: 10 });

kbPublicRouter.get("/public/kb", readLimiter, wrap(async (_req, res) => {
  res.set("Cache-Control", "public, max-age=60");
  res.json({ ok: true, answers: await publishedAnswers(db()) });
}));

kbPublicRouter.post("/public/kb/questions", askLimiter, wrap(async (req, res) => {
  const b = req.body ?? {};
  // A hidden field people never see: anything in it is a bot. It is told it worked, and nothing is saved.
  if (String(b.website ?? "").trim()) return res.json({ ok: true });
  const input = { question: String(b.question ?? ""), role: String(b.role ?? ""), name: b.name ?? null, email: b.email ?? null, firm: b.firm ?? null,
    notify: Boolean(b.notify), ip: String(req.ip ?? ""), userAgent: String(req.get("user-agent") ?? "") };
  const problems = askProblems(input);
  if (problems.length) return res.status(400).json({ ok: false, error: "invalid", problems });
  const saved = await ask(db(), input);
  res.json({ ok: true, id: saved.id, owner: input.role === "business_owner" });
}));

export const kbStaffRouter = express.Router();
kbStaffRouter.get("/kb/review", wrap(async (_req, res) => {
  const [rows, s] = await Promise.all([reviewList(db()), settings(db())]);
  res.json({ ok: true, questions: rows, settings: s, categories: CATEGORIES });
}));
kbStaffRouter.post("/kb/questions", wrap(async (req, res) => {
  const q = String(req.body?.question ?? "").trim();
  const a = String(req.body?.answer ?? "").trim();
  if (q.length < 10 || a.length < 2) return res.status(400).json({ ok: false, error: "question_and_answer_required" });
  const cat = CATEGORIES.includes(req.body?.category) ? req.body.category : "other";
  const r = await db().query(
    `INSERT INTO bi_kb_questions (question, answer, category, role, status, published, approved_by, approved_at, source)
     VALUES ($1, $2, $3, 'other', 'approved', true, $4, now(), 'staff') RETURNING id::text`, [q, a, cat, who(req)]);
  res.json({ ok: true, id: r.rows[0].id });
}));
kbStaffRouter.post("/kb/questions/:id/approve", wrap(async (req, res) => {
  if (!UUID.test(String(req.params.id))) return res.status(404).json({ ok: false, error: "not_found" });
  const q = await approve(db(), mail, String(req.params.id), who(req), {
    question: req.body?.question, answer: req.body?.answer, category: req.body?.category, publish: req.body?.publish !== false });
  if (!q) return res.status(404).json({ ok: false, error: "not_found" });
  res.json({ ok: true });
}));
kbStaffRouter.post("/kb/questions/:id/send-back", wrap(async (req, res) => {
  if (!UUID.test(String(req.params.id))) return res.status(404).json({ ok: false, error: "not_found" });
  await sendBack(db(), String(req.params.id), String(req.body?.note ?? ""));
  res.json({ ok: true });
}));
kbStaffRouter.post("/kb/questions/:id/reject", wrap(async (req, res) => {
  if (!UUID.test(String(req.params.id))) return res.status(404).json({ ok: false, error: "not_found" });
  await db().query(`UPDATE bi_kb_questions SET status = 'rejected', published = false, updated_at = now() WHERE id = $1`, [req.params.id]);
  res.json({ ok: true });
}));
kbStaffRouter.patch("/kb/questions/:id", wrap(async (req, res) => {
  if (!UUID.test(String(req.params.id))) return res.status(404).json({ ok: false, error: "not_found" });
  const b = req.body ?? {};
  await db().query(
    `UPDATE bi_kb_questions SET question = coalesce(nullif($2, ''), question), answer = coalesce(nullif($3, ''), answer),
            category = coalesce($4, category), published = coalesce($5, published), updated_at = now() WHERE id = $1`,
    [req.params.id, String(b.question ?? "").trim(), String(b.answer ?? "").trim(), CATEGORIES.includes(b.category) ? b.category : null,
      typeof b.published === "boolean" ? b.published : null]);
  res.json({ ok: true });
}));
kbStaffRouter.get("/kb/settings", wrap(async (_req, res) => res.json({ ok: true, settings: await settings(db()) })));
kbStaffRouter.put("/kb/settings", wrap(async (req, res) => {
  const t = (v: unknown) => String(v ?? "").trim() || null;
  const b = req.body ?? {};
  await saveSettings(db(), { enabled: Boolean(b.enabled), to_address: t(b.to_address), cc_address: t(b.cc_address), reply_to: t(b.reply_to), answers_to: t(b.answers_to) }, who(req));
  res.json({ ok: true, settings: await settings(db()) });
}));
kbStaffRouter.post("/kb/send-now", wrap(async (_req, res) => res.json({ ok: true, ...(await runBatch(db(), mail)) })));

/** Every 20 minutes: send any new questions to PGI America in one email. */
export function startKbBatchJob(): void {
  const tick = () => { void runBatch(db(), mail).then((r) => { if (r.sent) logger.info({ sent: r.sent }, "bi.kb.batch_sent"); })
    .catch((err) => logger.warn({ err: (err as Error)?.message }, "bi.kb.batch_failed")); };
  setInterval(tick, 20 * 60 * 1000).unref();
}
