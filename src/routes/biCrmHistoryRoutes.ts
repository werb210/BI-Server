// BI_SERVER_CRM_HISTORY_RECYCLE_v1 (Todd 2026-12-01, HubSpot parity) - the BI copy of BF-Server's field history and
// "Recently deleted" (src/db/migrations/2026_12_30_crm_history_recycle.sql). Mounted under /api/v1/bi behind
// requireAuth.
//   GET  /crm/contacts/:id/history, /crm/companies/:id/history   -> { history: [{ field, old_value, new_value, changed_by, source, changed_at }] }
//   GET  /crm/recycle-bin?entity=contact|company                  -> { records: [{ id, entity, record_id, label, deleted_at, deleted_by, days_left }] }
//   POST /crm/recycle-bin/:id/restore                             -> { result: restored | not_found | already_restored | exists }
import { Router } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { crmActorId } from "../lib/crmActor";

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function staffOnly(req: any, res: any, next: any) {
  const role = String(req.user?.role ?? "").toLowerCase();
  if (role !== "admin" && role !== "staff") return res.status(403).json({ error: "STAFF_OR_ADMIN_ONLY" });
  next();
}

for (const [path, entity] of [["contacts", "contact"], ["companies", "company"]] as const) {
  router.get(`/crm/${path}/:id/history`, async (req, res) => {
    const id = String(req.params.id ?? "");
    if (!UUID.test(id)) return res.status(400).json({ error: "invalid_id" });
    const field = typeof req.query.field === "string" && req.query.field ? req.query.field : null;
    try {
      const r = await pool.query(
        `SELECT id::text, field, old_value, new_value, changed_by, source, changed_at
           FROM crm_field_history
          WHERE entity = $1 AND record_id = $2::uuid AND ($3::text IS NULL OR field = $3)
          ORDER BY changed_at DESC, id DESC
          LIMIT 500`,
        [entity, id, field],
      );
      return res.json({ history: r.rows });
    } catch (err) {
      logger.error({ err, id }, "bi_crm_history_failed");
      return res.status(500).json({ error: "history_failed" });
    }
  });
}

router.get("/crm/recycle-bin", staffOnly, async (req, res) => {
  const entity = req.query.entity === "contact" || req.query.entity === "company" ? req.query.entity : null;
  try {
    const r = await pool.query(
      `SELECT id::text, entity, record_id::text, label, deleted_by, source, deleted_at,
              GREATEST(0, 30 - floor(extract(epoch FROM (now() - deleted_at)) / 86400))::int AS days_left,
              data ->> 'email' AS email
         FROM crm_deleted_records
        WHERE restored_at IS NULL AND deleted_at >= now() - interval '30 days' AND ($1::text IS NULL OR entity = $1)
        ORDER BY deleted_at DESC
        LIMIT 500`,
      [entity],
    );
    return res.json({ records: r.rows });
  } catch (err) {
    logger.error({ err }, "bi_crm_recycle_list_failed");
    return res.status(500).json({ error: "recycle_list_failed" });
  }
});

router.post("/crm/recycle-bin/:id/restore", staffOnly, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!UUID.test(id)) return res.status(400).json({ error: "invalid_id" });
  try {
    const r = await pool.query(`SELECT bf_crm_restore($1::uuid, $2::text) AS result`, [id, crmActorId(req)]);
    const result = String(r.rows[0]?.result ?? "not_found");
    if (result === "not_found") return res.status(404).json({ result });
    if (result === "exists" || result === "already_restored") return res.status(409).json({ result });
    return res.json({ result });
  } catch (err) {
    logger.error({ err, id }, "bi_crm_restore_failed");
    return res.status(500).json({ error: "restore_failed" });
  }
});

export default router;
