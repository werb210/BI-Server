// BI_SERVER_INTEGRATION_ERRORS_v1 - mounted at /api/v1/bi behind requireAuth (same shape as BF-Server /api/integration-errors).
//   GET  /integration-errors?service=&status=open|resolved
//   POST /integration-errors/:id/resolve
//   POST /integration-errors/resolve-all { service? }
import { Router } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";

const router = Router();
const SERVICES = ["sendgrid", "twilio", "microsoft", "signnow"];

router.get("/integration-errors", async (req, res) => {
  try {
    const service = SERVICES.includes(String(req.query.service)) ? String(req.query.service) : null;
    const status = String(req.query.status) === "resolved" ? "resolved" : "open";
    const params: unknown[] = [];
    const where = [status === "open" ? "resolved_at IS NULL" : "resolved_at IS NOT NULL"];
    if (service) { params.push(service); where.push(`service = $${params.length}`); }
    const rows = await pool.query(
      `SELECT id::text, 'BI' AS silo, service, kind, message, target, context, occurred_at, resolved_at
         FROM bi_integration_errors WHERE ${where.join(" AND ")} ORDER BY occurred_at DESC LIMIT 200`, params);
    const counts = await pool.query(`SELECT service, count(*)::int AS open, max(occurred_at) AS last_at FROM bi_integration_errors WHERE resolved_at IS NULL GROUP BY service`);
    const services: Record<string, { open: number; last_at: string | null }> = {};
    for (const s of SERVICES) services[s] = { open: 0, last_at: null };
    for (const r of counts.rows as any[]) services[r.service] = { open: r.open, last_at: r.last_at };
    return res.json({ errors: rows.rows, services });
  } catch (err) {
    logger.error({ err }, "bi.integration_errors.list_failed");
    return res.status(500).json({ error: "integration_errors_failed" });
  }
});

router.post("/integration-errors/resolve-all", async (req, res) => {
  try {
    const service = SERVICES.includes(String(req.body?.service)) ? String(req.body.service) : null;
    const r = await pool.query(`UPDATE bi_integration_errors SET resolved_at = now() WHERE resolved_at IS NULL ${service ? "AND service = $1" : ""}`, service ? [service] : []);
    return res.json({ ok: true, resolved: r.rowCount ?? 0 });
  } catch (err) {
    logger.error({ err }, "bi.integration_errors.resolve_all_failed");
    return res.status(500).json({ error: "integration_errors_failed" });
  }
});

router.post("/integration-errors/:id/resolve", async (req, res) => {
  try {
    const r = await pool.query(`UPDATE bi_integration_errors SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL`, [req.params.id]);
    return res.json({ ok: true, resolved: r.rowCount ?? 0 });
  } catch (err) {
    logger.error({ err }, "bi.integration_errors.resolve_failed");
    return res.status(500).json({ error: "integration_errors_failed" });
  }
});

export default router;
