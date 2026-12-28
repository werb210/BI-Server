// BI_SERVER_APPLICANT_DASHBOARD_v1 (Todd 2026-12-23) - the Boreal Risk Management app's home screen (US PGI only):
//   GET  /applicants/me/dashboard[?app=<publicId>]       where the file is, documents needed and why, quote, policy,
//                                                          what to sign, and the applicant's details
//   POST /applicants/me/documents  (files[] + doc_types[]) upload or replace a required document
//   POST /applicants/me/sign-requests/:id/open             the signing link for one item (marks it opened)
// Staff (portal, BI silo):
//   GET/POST /applications/:id/sign-requests, POST /applications/:id/sign-requests/:rid/(signed|cancel)
import { Router, type Response } from "express";
import { pool } from "../db";
import { authApplicant, type ApplicantReq } from "./applicantAuth";
import { requireAuth } from "../platform/auth";
import { requireStaffUser } from "../middleware/requireStaffUser";
import { applicantDashboard, APPLICANT_DOCS, myApplications, UPLOAD_OPEN_STATUSES } from "../services/applicantDashboard";
import { publicDocUploadFiles, ALLOWED_PUBLIC_DOC_TYPES_v368 } from "./biPublicApplicationRoutes";
import { getStorage } from "../lib/storage";
import { runOcrForDocument } from "../services/ocrRunner";
import { sniffFileType } from "../lib/fileSniff";
import { logHiddenError } from "../platform/safeError";

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APP_DOC_TYPES = new Set(APPLICANT_DOCS.map((d) => d.type).filter((t) => ALLOWED_PUBLIC_DOC_TYPES_v368.has(t)));

router.get("/applicants/me/dashboard", authApplicant, async (req: ApplicantReq, res: Response) => {
  try {
    const app = typeof req.query.app === "string" ? req.query.app.slice(0, 64) : null;
    return res.json({ ok: true, ...(await applicantDashboard(pool as any, String(req.applicantPhone), app)) });
  } catch (err) {
    return res.status(500).json({ ok: false, error: "dashboard_failed", requestId: logHiddenError(req as any, err, "dashboard_failed") });
  }
});

router.post("/applicants/me/documents", authApplicant, publicDocUploadFiles, async (req: ApplicantReq, res: Response) => {
  const apps = await myApplications(pool as any, String(req.applicantPhone));
  const wanted = typeof req.body?.app === "string" ? req.body.app : null;
  const app = (wanted ? apps.find((a) => a.public_id === wanted) : null) ?? apps[0];
  if (!app) return res.status(404).json({ ok: false, error: "no_application" });
  const status = String(app.status ?? "").toLowerCase();
  if (!UPLOAD_OPEN_STATUSES.includes(status) && app.stage !== "documents_pending") {
    return res.status(409).json({ ok: false, error: "uploads_closed", message: "Your application is with the insurer, so documents can't be changed here. We'll contact you if anything else is needed." });
  }
  const files = (req.files as Express.Multer.File[]) ?? [];
  if (!files.length) return res.status(400).json({ ok: false, error: "no_files" });
  const raw = req.body?.doc_types;
  const types: string[] = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : [];
  for (const [i, f] of files.entries()) {
    if (!APP_DOC_TYPES.has(String(types[i] ?? ""))) return res.status(400).json({ ok: false, error: "invalid_doc_type", file_index: i });
    const sniff = sniffFileType(f.buffer, f.originalname);
    if (!sniff.ok) return res.status(400).json({ ok: false, error: sniff.reason, file_index: i });
  }
  const store = getStorage();
  const created: Array<{ id: string; doc_type: string; filename: string }> = [];
  for (const [i, f] of files.entries()) {
    const docType = types[i]!;
    let put;
    try {
      put = await store.put({ buffer: f.buffer, filename: f.originalname, contentType: f.mimetype, pathPrefix: `applications/${app.id}` });
    } catch (err) {
      return res.status(502).json({ ok: false, error: "storage_failed", requestId: logHiddenError(req as any, err, "storage_failed") });
    }
    // Same row rules as the website upload: one live document per type, a new copy replaces it and goes back to review.
    const ins = await pool.query(
      `INSERT INTO bi_documents
         (application_id, doc_type, original_filename, storage_key, blob_name, blob_url, sha256_hash, mime_type, bytes, uploaded_by_actor, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'applicant','client_app')
       ON CONFLICT (application_id, doc_type) WHERE purged_at IS NULL
       DO UPDATE SET original_filename = EXCLUDED.original_filename, mime_type = EXCLUDED.mime_type, bytes = EXCLUDED.bytes,
                     blob_url = EXCLUDED.blob_url, storage_key = EXCLUDED.storage_key, blob_name = EXCLUDED.blob_name,
                     sha256_hash = EXCLUDED.sha256_hash, created_at = NOW(), review_status = 'pending', rejection_reason = NULL,
                     pgi_document_id = NULL, forwarded_to_carrier_at = NULL
       RETURNING id`,
      [app.id, docType, f.originalname, put.blobName, put.blobName, put.url, put.hash, f.mimetype, put.sizeBytes]);
    const id = String(ins.rows[0].id);
    created.push({ id, doc_type: docType, filename: f.originalname });
    void runOcrForDocument(id, f).catch(() => { /* logged inside */ });
    await pool.query(`INSERT INTO bi_activity (application_id, actor_type, event_type, summary) VALUES ($1, 'applicant', 'document_uploaded', $2)`,
      [app.id, `Document uploaded in the app: ${f.originalname}`]).catch(() => undefined);
  }
  await pool.query(
    `UPDATE bi_applications SET status = 'document_review', updated_at = NOW()
      WHERE id = $1 AND status IN ('in_progress', 'docs_rejected', 'created')`, [app.id])
    .catch((err) => console.warn("[applicant-documents] status advance failed", err instanceof Error ? err.message : String(err)));
  return res.json({ ok: true, documents: created });
});

router.post("/applicants/me/sign-requests/:id/open", authApplicant, async (req: ApplicantReq, res: Response) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ ok: false, error: "not_found" });
  const r = await pool.query(
    `UPDATE bi_applicant_sign_requests s SET status = CASE WHEN s.status = 'sent' THEN 'opened' ELSE s.status END,
            opened_at = COALESCE(s.opened_at, now())
       FROM bi_applications a
      WHERE s.id = $1::uuid AND a.id = s.application_id AND s.status <> 'cancelled'
        AND (a.applicant_phone_e164 = $2 OR a.guarantor_phone = $2)
      RETURNING s.url, s.title`, [id, String(req.applicantPhone)]);
  if (!r.rows[0]) return res.status(404).json({ ok: false, error: "not_found" });
  return res.json({ ok: true, url: r.rows[0].url, title: r.rows[0].title });
});

// ---- staff ----
const staff = [requireAuth, requireStaffUser] as const;
router.get("/applications/:id/sign-requests", ...staff, async (req, res) => {
  if (!UUID.test(String(req.params.id))) return res.status(404).json({ ok: false, error: "not_found" });
  const r = await pool.query(`SELECT id::text, title, url, status, created_by, created_at, opened_at, signed_at FROM bi_applicant_sign_requests WHERE application_id = $1::uuid ORDER BY created_at DESC`, [req.params.id]);
  return res.json({ ok: true, items: r.rows });
});
// BI_SERVER_POLICY_DOCS_v1 - staff add the policy papers; the applicant sees and downloads them in the app.
// BI_SERVER_MAYA_BI_v1 - "Things to double-check from calls" on a PGI application (staff only).
router.get("/applications/:id/conversation-checks", ...staff, async (req: any, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) return res.status(404).json({ ok: false, error: "not_found" });
  try {
    const { listConversationChecks } = await import("../services/mayaBi");
    res.json({ ok: true, data: await listConversationChecks(pool as any, String(req.params.id)) });
  } catch (err) { logHiddenError(req, err, "conversation_checks.list"); res.status(500).json({ ok: false }); }
});
router.post("/applications/:id/conversation-checks/:checkId/reviewed", ...staff, async (req: any, res) => {
  const done = req.body?.reviewed !== false;
  const who = String(req.user?.name ?? req.user?.email ?? "") || null;
  try {
    const r = await pool.query(
      `UPDATE bi_conversation_checks SET reviewed_at = CASE WHEN $3 THEN now() END, reviewed_by = CASE WHEN $3 THEN $4 END
        WHERE id::text = $1 AND application_id::text = $2 RETURNING id`, [String(req.params.checkId), String(req.params.id), done, who]);
    if (!r.rows.length) return res.status(404).json({ ok: false, error: "not_found" });
    res.json({ ok: true });
  } catch (err) { logHiddenError(req, err, "conversation_checks.reviewed"); res.status(500).json({ ok: false }); }
});

router.post("/applications/:id/policy-documents", ...staff, publicDocUploadFiles, async (req: any, res) => {
  const appId = String(req.params.id);
  if (!UUID.test(appId)) return res.status(404).json({ ok: false, error: "not_found" });
  const found = await pool.query(`SELECT 1 FROM bi_applications WHERE id = $1::uuid`, [appId]);
  if (!found.rows.length) return res.status(404).json({ ok: false, error: "not_found" });
  const files = (req.files as Express.Multer.File[]) ?? [];
  if (!files.length) return res.status(400).json({ ok: false, error: "no_files" });
  const store = getStorage();
  const ids: string[] = [];
  for (const f of files) {
    const sniff = sniffFileType(f.buffer, f.originalname);
    if (!sniff.ok) return res.status(400).json({ ok: false, error: sniff.reason });
    let put;
    try { put = await store.put({ buffer: f.buffer, filename: f.originalname, contentType: f.mimetype, pathPrefix: `applications/${appId}/policy` }); }
    catch (err) { return res.status(502).json({ ok: false, error: "storage_failed", requestId: logHiddenError(req as any, err, "storage_failed") }); }
    const r = await pool.query(
      `INSERT INTO bi_documents (application_id, doc_type, doc_slot, original_filename, storage_key, blob_name, blob_url, sha256_hash, mime_type, bytes, uploaded_by_actor, review_status)
       VALUES ($1, 'other', 'policy', $2, $3, $3, $4, $5, $6, $7, 'staff', 'accepted') RETURNING id::text`,
      [appId, f.originalname, put.blobName, put.url, put.hash, f.mimetype, put.sizeBytes]);
    ids.push(r.rows[0].id);
  }
  void import("../services/push/biPushSender").then((m) => m.notifyBiApplicant({ applicationId: appId, kind: "APPLICATION_UPDATE", title: "Your policy documents are ready", body: "Open the Boreal Risk Management app to view them.", dedupeKey: "policy_docs" }))
    .catch((err) => logHiddenError(req as any, err, "policy_docs_push_failed"));
  return res.json({ ok: true, ids });
});

router.get("/applicants/me/policy-documents/:docId", authApplicant, async (req: ApplicantReq, res: Response) => {
  const docId = String(req.params.docId);
  if (!UUID.test(docId)) return res.status(404).json({ ok: false, error: "not_found" });
  const apps = await myApplications(pool as any, String(req.applicantPhone));
  const r = await pool.query(
    `SELECT original_filename, blob_name, mime_type FROM bi_documents
      WHERE id = $1::uuid AND doc_slot = 'policy' AND purged_at IS NULL AND application_id = ANY($2::uuid[])`, [docId, apps.map((a) => a.id)]);
  const row = r.rows[0];
  if (!row?.blob_name) return res.status(404).json({ ok: false, error: "not_found" });
  const got = await getStorage().get(row.blob_name);
  if (!got) return res.status(404).json({ ok: false, error: "file_missing" });
  res.setHeader("Content-Type", row.mime_type || got.contentType || "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${String(row.original_filename || "policy.pdf").replace(/[\r\n"\\]/g, "_")}"`);
  return res.end(got.buffer);
});

router.post("/applications/:id/sign-requests", ...staff, async (req: any, res) => {
  const appId = String(req.params.id);
  if (!UUID.test(appId)) return res.status(404).json({ ok: false, error: "not_found" });
  const title = String(req.body?.title ?? "").trim().slice(0, 200);
  const url = String(req.body?.url ?? "").trim();
  if (!title) return res.status(400).json({ ok: false, error: "title_required" });
  if (!/^https:\/\/[^\s]+$/i.test(url) || url.length > 2000) return res.status(400).json({ ok: false, error: "https_url_required" });
  const app = await pool.query(`SELECT id FROM bi_applications WHERE id = $1::uuid`, [appId]);
  if (!app.rows[0]) return res.status(404).json({ ok: false, error: "not_found" });
  const who = String(req.user?.staffUserId ?? req.user?.userId ?? req.user?.sub ?? "") || null;
  const r = await pool.query(`INSERT INTO bi_applicant_sign_requests (application_id, title, url, created_by) VALUES ($1::uuid, $2, $3, $4) RETURNING id::text, title, status, created_at`, [appId, title, url, who]);
  await pool.query(`INSERT INTO bi_activity (application_id, actor_type, event_type, summary) VALUES ($1, 'staff', 'sign_request_sent', $2)`, [appId, `Sent to sign in the app: ${title}`]).catch(() => undefined);
  void import("../services/push/biPushSender").then((m) => m.notifyBiApplicant({ applicationId: appId, kind: "APPLICATION_UPDATE", title: "Something to sign", body: `${title} is ready to sign in the app.`, dedupeKey: `sign:${r.rows[0].id}` })).catch(() => undefined);
  return res.status(201).json({ ok: true, item: r.rows[0] });
});
router.post("/applications/:id/sign-requests/:rid/:action(signed|cancel)", ...staff, async (req, res) => {
  if (!UUID.test(String(req.params.id)) || !UUID.test(String(req.params.rid))) return res.status(404).json({ ok: false, error: "not_found" });
  const signed = req.params.action === "signed";
  const r = await pool.query(
    `UPDATE bi_applicant_sign_requests SET status = $3, signed_at = CASE WHEN $3 = 'signed' THEN now() ELSE signed_at END
      WHERE id = $1::uuid AND application_id = $2::uuid RETURNING id`, [req.params.rid, req.params.id, signed ? "signed" : "cancelled"]);
  if (!r.rows[0]) return res.status(404).json({ ok: false, error: "not_found" });
  return res.json({ ok: true });
});

export default router;
