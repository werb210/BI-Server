// BI_SERVER_CRM_HISTORY_RECYCLE_v1 (Todd 2026-12-01, HubSpot parity) - the BI copy of BF-Server's field history and
// "Recently deleted" (src/db/migrations/2026_12_30_crm_history_recycle.sql). Mounted under /api/v1/bi behind
// requireAuth.
//   GET  /crm/contacts/:id/history, /crm/companies/:id/history   -> { data: [{ field, label, old_value, new_value, changed_by, source, source_label, changed_at }] }
//   GET  /crm/recycle-bin?entity=contact|company&q=               -> { data: [{ id, entity, record_id, label, email, deleted_at, purge_at, days_left }] }
//   POST /crm/recycle-bin/:id/restore                             -> { ok, result: restored, entity, record_id } (404 not_found, 409 exists / already_restored)
import { Router } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { crmActorId } from "../lib/crmActor";

const router = Router();
// The same labels and response shapes as BF-Server's src/routes/crm/historyRecycle.ts, so the portal's History tab and
// Recently deleted page work on both.
const FIELD_LABELS: Record<string, string> = {
  full_name: "Name", first_name: "First name", last_name: "Last name", email: "Email", phone_e164: "Phone", title: "Job title",
  company_id: "Company", tags: "Tags", notes: "Notes", legal_name: "Company name", operating_name: "Operating name",
  outreach_status: "Outreach status", outreach_owner_id: "Owner", owner_id: "Owner", lifecycle_stage: "Lifecycle stage",
};
function fieldLabel(field: string): string {
  if (FIELD_LABELS[field]) return FIELD_LABELS[field]!;
  const t = field.replace(/_/g, " ").trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : field;
}
const SOURCE_LABELS: Record<string, string> = {
  staff: "Portal", import: "Import", merge: "Merge", email: "Email", restore: "Restore", system: "Automatic", api: "API",
};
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
      return res.json({
        data: (r.rows as any[]).map((row) => ({
          ...row,
          label: fieldLabel(row.field),
          source_label: SOURCE_LABELS[row.source] ?? row.source,
          changed_by_name: row.source === "system" ? "Automatic" : null,
        })),
      });
    } catch (err) {
      logger.error({ err, id }, "bi_crm_history_failed");
      return res.status(500).json({ error: "history_failed" });
    }
  });
}

router.get("/crm/recycle-bin", staffOnly, async (req, res) => {
  const entity = req.query.entity === "contact" || req.query.entity === "company" ? req.query.entity : null;
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  try {
    const r = await pool.query(
      `SELECT id::text, entity, record_id::text, label, deleted_by, source, deleted_at,
              GREATEST(0, 30 - floor(extract(epoch FROM (now() - deleted_at)) / 86400))::int AS days_left,
              data ->> 'email' AS email, NULL::text AS detail, NULL::text AS deleted_by_name,
              deleted_at + interval '30 days' AS purge_at
         FROM crm_deleted_records
        WHERE restored_at IS NULL AND deleted_at >= now() - interval '30 days' AND ($1::text IS NULL OR entity = $1)
          AND ($2::text = '' OR label ILIKE '%' || $2::text || '%' OR COALESCE(data ->> 'email', '') ILIKE '%' || $2::text || '%')
        ORDER BY deleted_at DESC
        LIMIT 500`,
      [entity, q],
    );
    return res.json({ data: r.rows });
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
    const own = await pool.query(`SELECT entity, record_id::text FROM crm_deleted_records WHERE id = $1::uuid`, [id]);
    return res.json({ ok: true, result, entity: own.rows[0]?.entity, record_id: own.rows[0]?.record_id });
  } catch (err) {
    logger.error({ err, id }, "bi_crm_restore_failed");
    return res.status(500).json({ error: "restore_failed" });
  }
});

export default router;
