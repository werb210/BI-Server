// BI_SERVER_PGI_PACK_v1 (Todd 2026-12-29) - the tracked PGI pack.
// Public (boreal.insure/pack, CORS like the partner intake):
//   GET  /api/v1/bi/public/pack?t=           the pack's files (titles only; nothing about the person)
//   GET  /api/v1/bi/public/pack/file/:id?t=  one file (byte ranges for video)
//   POST /api/v1/bi/public/pack/ping         { t, session, item_id?, seconds } - viewing time
// Staff (behind requireAuth):
//   GET  /api/v1/bi/pgi-pack/items           POST { title, kind, content_type, data(base64), sort? }   PUT /items/:id   DELETE /items/:id
//   GET  /api/v1/bi/pgi-pack/link/:contactId?channel=li|em   this person's link, made out from me
//   GET  /api/v1/bi/pgi-pack/contacts/:contactId/views
import express, { type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { createTask } from "../workers/marketingWorker";
import { MAX_FILE_BYTES, contactViews, listItems, packUrl, parseRange, readPackToken, recordPing } from "../services/pgiPack/pack";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES: Record<string, "video" | "pdf"> = { "video/mp4": "video", "video/quicktime": "video", "video/webm": "video", "application/pdf": "pdf" };
const userKey = (req: Request) => { const u = (req as any).user ?? {}; const v = String(u.id ?? u.userId ?? u.sub ?? "").slice(0, 64); return v || null; };
const fail = (res: Response, err: unknown, where: string) => { logger.error({ err }, where); res.status(500).json({ ok: false, error: "failed" }); };

export const pgiPackPublicRouter = express.Router();
const pingLimiter = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false });

pgiPackPublicRouter.get("/public/pack", async (req, res) => {
  try {
    if (!readPackToken(req.query.t)) return res.status(404).json({ ok: false, error: "bad_link" });
    const items = (await listItems(pool as any)).map((i: any) => ({ id: i.id, title: i.title, kind: i.kind, content_type: i.content_type, size_bytes: i.size_bytes }));
    res.setHeader("Cache-Control", "no-store");
    return res.json({ ok: true, items });
  } catch (err) { return fail(res, err, "pgi_pack_public_list_failed"); }
});

pgiPackPublicRouter.get("/public/pack/file/:id", async (req, res) => {
  try {
    const id = String(req.params.id);
    if (!UUID.test(id) || !readPackToken(req.query.t)) return res.status(404).end();
    const f = (await pool.query(`SELECT title, content_type, content FROM bi_pack_items WHERE id = $1::uuid AND active`, [id])).rows[0];
    if (!f) return res.status(404).end();
    const buf: Buffer = Buffer.from(f.content);
    res.setHeader("Content-Type", f.content_type);
    // helmet's defaults (same-origin resource policy, no framing) would stop boreal.insure showing the file.
    res.removeHeader("X-Frame-Options");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors https://www.boreal.insure https://boreal.insure");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Disposition", `inline; filename="${String(f.title).replace(/[^\w. -]+/g, "_").slice(0, 80)}"`);
    const range = parseRange(req.header("range"), buf.length);
    if (range) {
      res.status(206);
      res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${buf.length}`);
      res.setHeader("Content-Length", String(range.end - range.start + 1));
      return res.end(buf.subarray(range.start, range.end + 1));
    }
    res.setHeader("Content-Length", String(buf.length));
    return res.end(buf);
  } catch (err) { return fail(res, err, "pgi_pack_public_file_failed"); }
});

pgiPackPublicRouter.post("/public/pack/ping", pingLimiter, express.json({ limit: "4kb" }), async (req, res) => {
  try {
    const r = await recordPing(pool as any, {
      token: req.body?.t, session: req.body?.session, itemId: req.body?.item_id, seconds: req.body?.seconds,
      ip: String(req.ip ?? ""), userAgent: String(req.get("user-agent") ?? ""),
    }, { task: createTask });
    return res.status(r.ok ? 200 : 400).json({ ok: r.ok, error: r.error });
  } catch (err) { return fail(res, err, "pgi_pack_ping_failed"); }
});

export const pgiPackStaffRouter = express.Router();

pgiPackStaffRouter.get("/pgi-pack/items", async (_req, res) => {
  try { return res.json({ ok: true, items: await listItems(pool as any, false) }); } catch (err) { return fail(res, err, "pgi_pack_items_failed"); }
});

pgiPackStaffRouter.post("/pgi-pack/items", express.json({ limit: "60mb" }), async (req, res) => {
  try {
    const title = String(req.body?.title ?? "").trim().slice(0, 120);
    const type = String(req.body?.content_type ?? "").toLowerCase();
    const kind = TYPES[type];
    if (!title || !kind) return res.status(400).json({ ok: false, error: "title_and_mp4_mov_webm_or_pdf_required" });
    const data = Buffer.from(String(req.body?.data ?? ""), "base64");
    if (!data.length) return res.status(400).json({ ok: false, error: "file_required" });
    if (data.length > MAX_FILE_BYTES) return res.status(413).json({ ok: false, error: "file_too_large", max_mb: MAX_FILE_BYTES / 1024 / 1024 });
    const sort = Number.isFinite(Number(req.body?.sort)) ? Math.floor(Number(req.body.sort)) : 100;
    const r = await pool.query(
      `INSERT INTO bi_pack_items (title, kind, content_type, size_bytes, content, sort, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text`,
      [title, kind, type, data.length, data, sort, userKey(req)]);
    return res.status(201).json({ ok: true, id: r.rows[0].id });
  } catch (err) { return fail(res, err, "pgi_pack_upload_failed"); }
});

pgiPackStaffRouter.put("/pgi-pack/items/:id", express.json(), async (req, res) => {
  try {
    const id = String(req.params.id);
    if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "bad_id" });
    const title = req.body?.title === undefined ? null : String(req.body.title).trim().slice(0, 120) || null;
    const sort = req.body?.sort === undefined ? null : Math.floor(Number(req.body.sort));
    const active = typeof req.body?.active === "boolean" ? req.body.active : null;
    const r = await pool.query(
      `UPDATE bi_pack_items SET title = coalesce($2, title), sort = coalesce($3, sort), active = coalesce($4, active) WHERE id = $1::uuid RETURNING id`,
      [id, title, Number.isFinite(sort) ? sort : null, active]);
    return r.rows.length ? res.json({ ok: true }) : res.status(404).json({ ok: false, error: "not_found" });
  } catch (err) { return fail(res, err, "pgi_pack_update_failed"); }
});

pgiPackStaffRouter.delete("/pgi-pack/items/:id", async (req, res) => {
  try {
    const id = String(req.params.id);
    if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "bad_id" });
    // Kept (switched off) so past views still name the file.
    const r = await pool.query(`UPDATE bi_pack_items SET active = false WHERE id = $1::uuid RETURNING id`, [id]);
    return r.rows.length ? res.json({ ok: true }) : res.status(404).json({ ok: false, error: "not_found" });
  } catch (err) { return fail(res, err, "pgi_pack_delete_failed"); }
});

pgiPackStaffRouter.get("/pgi-pack/link/:contactId", async (req, res) => {
  const id = String(req.params.contactId);
  if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "bad_id" });
  const channel = ["li", "em", "sms"].includes(String(req.query.channel)) ? String(req.query.channel) : "x";
  return res.json({ ok: true, url: packUrl(id, userKey(req), channel) });
});

pgiPackStaffRouter.get("/pgi-pack/contacts/:contactId/views", async (req, res) => {
  try {
    const id = String(req.params.contactId);
    if (!UUID.test(id)) return res.status(400).json({ ok: false, error: "bad_id" });
    return res.json({ ok: true, views: await contactViews(pool as any, id) });
  } catch (err) { return fail(res, err, "pgi_pack_views_failed"); }
});
