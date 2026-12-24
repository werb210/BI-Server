// BI_SERVER_UNIPILE_v1 (Todd 2026-12-20) - LinkedIn through Unipile.
// Public (before express.json, raw body for the signature):
//   POST /api/v1/bi/unipile/webhook                 Unipile deliveries (message.new, message.receipt.read, relation.new)
// Staff (behind requireAuth):
//   GET  /api/v1/bi/unipile/status                  connected? which staff have an account, the webhook address
//   PUT  /api/v1/bi/unipile/my-account              { account_id } - link my Unipile LinkedIn account (acc_...)
//   POST /api/v1/bi/unipile/webhook/register        creates the Unipile webhook; returns the secret to store in Azure
//   POST /api/v1/bi/unipile/intake                  { url, sequence_id, tags? } - a Sales Navigator search
//   GET  /api/v1/bi/unipile/intakes                 recent intakes and what happened
//   PUT  /api/v1/bi/unipile/sequences/:id           { autopilot?, after_email? }
//   GET  /api/v1/bi/unipile/videos                  POST { name, content_type, data(base64), is_default? }  DELETE /videos/:id
//   GET  /api/v1/bi/unipile/videos/:id/file         the video itself (for the preview)
//   GET  /api/v1/bi/unipile/contacts/:id/activity   LinkedIn activity for one contact
import express, { type Request, type Response } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { requireStaffUser } from "../middleware/requireStaffUser";
import { API } from "../services/fieldReps";
import { createTask } from "../workers/marketingWorker";
import { MAX_VIDEO_BYTES, handleWebhook } from "../services/linkedin/autopilot";
import { createWebhook, getProfile, unipileConfigured, verifySignature } from "../services/linkedin/unipile";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const userKey = (req: Request) => { const u = (req as any).user ?? {}; const v = String(u.id ?? u.userId ?? u.sub ?? u.email ?? "").slice(0, 120); return v || null; };
const myName = (req: Request) => { const u = (req as any).user ?? {}; return String(u.name ?? [u.first_name, u.last_name].filter(Boolean).join(" ") ?? "").trim().slice(0, 120) || null; };
const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"];
export const WEBHOOK_PATH = "/api/v1/bi/unipile/webhook";
const webhookUrl = () => `${API()}${WEBHOOK_PATH}`; // BI-Server's public address

/** Public webhook: raw body, checked against UNIPILE_WEBHOOK_SECRET. */
export const biUnipileWebhookRouter = express.Router();
biUnipileWebhookRouter.post(WEBHOOK_PATH, express.raw({ type: "*/*", limit: "2mb" }), async (req: Request, res: Response) => {
  const secret = (process.env.UNIPILE_WEBHOOK_SECRET || "").trim();
  const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  if (!secret || !verifySignature(raw, req.get("unipile-signature") ?? undefined, secret)) return res.status(401).json({ ok: false });
  let ev: any;
  try { ev = JSON.parse(raw); } catch { return res.status(400).json({ ok: false }); }
  res.json({ ok: true }); // answer fast; Unipile retries slow endpoints
  try {
    const out = await handleWebhook(pool as any, createTask, ev);
    logger.info({ type: ev?.event ?? ev?.type, out }, "unipile.webhook");
  } catch (err) { logger.warn({ err: (err as Error)?.message }, "unipile.webhook_failed"); }
});

export const biUnipileRouter = express.Router();
biUnipileRouter.use("/unipile", requireStaffUser);

biUnipileRouter.get("/unipile/status", async (_req, res) => {
  const accounts = (await pool.query(`SELECT user_id, user_name, account_id, enabled, own_provider_id IS NOT NULL AS checked, disconnected_at, disconnect_reason FROM bi_li_unipile_accounts ORDER BY user_name`)).rows;
  res.json({ ok: true, data: { configured: unipileConfigured(), webhook_secret_set: Boolean((process.env.UNIPILE_WEBHOOK_SECRET || "").trim()), webhook_url: webhookUrl(), accounts } });
});

biUnipileRouter.put("/unipile/my-account", async (req, res) => {
  // BI_SERVER_UNIPILE_LINK_FOR_STAFF_v1 (Todd 2026-12-20) - an admin can link a LinkedIn account for another staff member.
  const role = String((req as any).user?.role ?? "").toLowerCase();
  const forUser = String(req.body?.for_user_id ?? "").trim();
  if (forUser && role !== "admin") return res.status(403).json({ ok: false, message: "Only an admin can link an account for someone else." });
  if (forUser && !UUID.test(forUser)) return res.status(400).json({ ok: false, message: "Choose a staff member." });
  const me = forUser || userKey(req);
  const accountId = String(req.body?.account_id ?? "").trim();
  if (!me) return res.status(401).json({ ok: false });
  if (!/^acc_[A-Za-z0-9_-]{4,80}$/.test(accountId) && accountId !== "") return res.status(400).json({ ok: false, message: "That doesn't look like a Unipile account id (acc_...)." });
  if (!accountId) { await pool.query(`DELETE FROM bi_li_unipile_accounts WHERE user_id = $1`, [me]); return res.json({ ok: true }); }
  let own: string | null = null;
  try { own = (await getProfile(accountId, "me"))?.id ?? null; } catch (err) { logger.warn({ err: (err as Error)?.message }, "unipile.own_profile_failed"); }
  await pool.query(
    `INSERT INTO bi_li_unipile_accounts (user_id, user_name, account_id, own_provider_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET user_name = EXCLUDED.user_name, account_id = EXCLUDED.account_id, own_provider_id = coalesce(EXCLUDED.own_provider_id, bi_li_unipile_accounts.own_provider_id), enabled = true, updated_at = now(),
         -- BI_SERVER_RELINK_CLEARS_DISCONNECT_v1 - linking again with a working account clears the "Disconnected" warning at once.
         warm_from = CASE WHEN $4::text IS NOT NULL AND bi_li_unipile_accounts.disconnected_at IS NOT NULL THEN now() ELSE bi_li_unipile_accounts.warm_from END,
         disconnect_reason = CASE WHEN $4::text IS NOT NULL THEN NULL ELSE bi_li_unipile_accounts.disconnect_reason END,
         disconnected_at = CASE WHEN $4::text IS NOT NULL THEN NULL ELSE bi_li_unipile_accounts.disconnected_at END`,
    [me, (String(req.body?.user_name ?? "").trim().slice(0, 120) || (forUser ? null : myName(req))), accountId, own]); // BI_SERVER_UNIPILE_NAME_v1 - the portal sends the name
  res.json({ ok: true, data: { account_id: accountId, checked: !!own } });
});

biUnipileRouter.post("/unipile/webhook/register", async (_req, res) => {
  if (!unipileConfigured()) return res.status(409).json({ ok: false, message: "Add UNIPILE_API_KEY in Azure first." });
  try {
    const w = await createWebhook(webhookUrl());
    // The secret is shown once so Todd can put it in Azure as UNIPILE_WEBHOOK_SECRET; it is not stored here.
    res.json({ ok: true, data: { id: w.id, secret: w.secret, url: webhookUrl() } });
  } catch (err) { res.status(502).json({ ok: false, message: (err as Error)?.message ?? "Unipile refused" }); }
});

biUnipileRouter.post("/unipile/intake", async (req, res) => {
  const me = userKey(req);
  const url = String(req.body?.url ?? "").trim();
  const sequenceId = String(req.body?.sequence_id ?? "");
  if (!/^https:\/\/www\.linkedin\.com\/sales\/search\/people/i.test(url)) return res.status(400).json({ ok: false, message: "Paste a Sales Navigator people search link (linkedin.com/sales/search/people...)." });
  if (!UUID.test(sequenceId)) return res.status(400).json({ ok: false, message: "Choose the LinkedIn sequence for people without an email." });
  const acc = (await pool.query(`SELECT account_id FROM bi_li_unipile_accounts WHERE user_id = $1 AND enabled`, [me])).rows[0];
  if (!acc) return res.status(409).json({ ok: false, message: "Link your Unipile LinkedIn account first." });
  const tags = (Array.isArray(req.body?.tags) && req.body.tags.length ? req.body.tags : ["lender"]).map((t: unknown) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 10);
  // BI_SERVER_LI_READ_BUDGET_v1 - queued; the autopilot brings people in a day's LinkedIn allowance at a time.
  const max = Math.max(1, Math.min(2500, Number(req.body?.max) || 2500));
  const id = (await pool.query(`INSERT INTO bi_li_intakes (url, sequence_id, user_id, user_name, tags, max_people, status) VALUES ($1, $2::uuid, $3, $4, $5::text[], $6, 'queued') RETURNING id::text`,
    [url, sequenceId, me, myName(req), tags, max])).rows[0].id;
  res.status(202).json({ ok: true, data: { id } });
});

biUnipileRouter.get("/unipile/intakes", async (_req, res) => {
  // BI_SERVER_INTAKE_EMAIL_STATUS_v1 - where the people who already had an email stand in the email flows now.
  const rows = (await pool.query(`SELECT i.id::text, i.url, i.status, i.found, i.matched, i.created, i.to_email, i.to_linkedin, i.error, i.created_at, i.finished_at, s.name AS sequence, i.next_offset, i.max_people,
           cardinality(i.email_contact_ids) AS email_tracked,
           (SELECT count(*) FROM unnest(i.email_contact_ids) x WHERE EXISTS (SELECT 1 FROM bi_flow_members m WHERE m.contact_id = x AND m.first_sent_at < i.created_at))::int AS email_before,
           (SELECT count(*) FROM unnest(i.email_contact_ids) x WHERE NOT EXISTS (SELECT 1 FROM bi_flow_members m WHERE m.contact_id = x AND m.first_sent_at < i.created_at)
                                                               AND EXISTS (SELECT 1 FROM bi_flow_members m WHERE m.contact_id = x AND m.first_sent_at >= i.created_at))::int AS email_since,
           (SELECT count(*) FROM unnest(i.email_contact_ids) x WHERE EXISTS (SELECT 1 FROM bi_flow_members m WHERE m.contact_id = x)
                                                               AND NOT EXISTS (SELECT 1 FROM bi_flow_members m WHERE m.contact_id = x AND m.first_sent_at IS NOT NULL))::int AS email_waiting,
           (SELECT count(*) FROM unnest(i.email_contact_ids) x WHERE NOT EXISTS (SELECT 1 FROM bi_flow_members m WHERE m.contact_id = x))::int AS email_none
                                    FROM bi_li_intakes i LEFT JOIN bi_li_sequences s ON s.id = i.sequence_id ORDER BY i.created_at DESC LIMIT 30`)).rows;
  res.json({ ok: true, data: rows });
});

biUnipileRouter.put("/unipile/sequences/:id", async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(400).json({ ok: false });
  const b = req.body ?? {};
  if (b.after_email === true) await pool.query(`UPDATE bi_li_sequences SET after_email = false WHERE id <> $1::uuid`, [id]); // only one "after email" sequence
  await pool.query(`UPDATE bi_li_sequences SET autopilot = coalesce($2, autopilot), after_email = coalesce($3, after_email) WHERE id = $1::uuid`,
    [id, typeof b.autopilot === "boolean" ? b.autopilot : null, typeof b.after_email === "boolean" ? b.after_email : null]);
  res.json({ ok: true });
});

biUnipileRouter.get("/unipile/videos", async (_req, res) => {
  const rows = (await pool.query(`SELECT id::text, name, content_type, size_bytes, owner_id, owner_name, is_default, created_at FROM bi_li_videos ORDER BY created_at DESC`)).rows;
  res.json({ ok: true, data: rows });
});
biUnipileRouter.post("/unipile/videos", express.json({ limit: "30mb" }), async (req, res) => {
  const name = String(req.body?.name ?? "").trim().slice(0, 120);
  const type = String(req.body?.content_type ?? "");
  const data = String(req.body?.data ?? "").replace(/^data:[^;]+;base64,/, "");
  if (!name || !VIDEO_TYPES.includes(type)) return res.status(400).json({ ok: false, message: "Upload an MP4, MOV or WebM video with a name." });
  const buf = Buffer.from(data, "base64");
  if (!buf.length) return res.status(400).json({ ok: false, message: "The video was empty." });
  if (buf.length > MAX_VIDEO_BYTES) return res.status(400).json({ ok: false, message: "LinkedIn videos must be 20 MB or smaller." });
  const me = userKey(req);
  if (req.body?.is_default === true) await pool.query(`UPDATE bi_li_videos SET is_default = false WHERE owner_id IS NOT DISTINCT FROM $1`, [me]);
  const row = (await pool.query(`INSERT INTO bi_li_videos (owner_id, owner_name, name, content_type, size_bytes, content, is_default) VALUES ($1, $2, $3, $4, $5, $6, $7)
                                 RETURNING id::text, name, content_type, size_bytes, is_default`, [me, myName(req), name, type, buf.length, buf, req.body?.is_default === true])).rows[0];
  res.status(201).json({ ok: true, data: row });
});
biUnipileRouter.delete("/unipile/videos/:id", async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(400).json({ ok: false });
  await pool.query(`DELETE FROM bi_li_videos WHERE id = $1::uuid`, [id]);
  res.json({ ok: true });
});
biUnipileRouter.get("/unipile/videos/:id/file", async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(400).end();
  const v = (await pool.query(`SELECT content_type, content FROM bi_li_videos WHERE id = $1::uuid`, [id])).rows[0];
  if (!v) return res.status(404).end();
  res.setHeader("Content-Type", v.content_type);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.end(Buffer.from(v.content));
});

biUnipileRouter.get("/unipile/contacts/:id/activity", async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(400).json({ ok: false });
  const rows = (await pool.query(`SELECT kind, at, user_id, detail FROM bi_li_events WHERE contact_id = $1::uuid ORDER BY at DESC LIMIT 200`, [id])).rows;
  res.json({ ok: true, data: rows });
});
