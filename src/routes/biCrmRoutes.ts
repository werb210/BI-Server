import { logHiddenError } from "../platform/safeError";
import { clearContactSendHistory, planCompanyDelete, planContactDelete } from "../crm/bulkDeletePlan"; // BI_SERVER_v914_PARTIAL_BULK_DELETE
import { Router } from "express";
// BI_SERVER_BLOCK_v254_CRM_CONTACTS_ENHANCED_v1
import { logger } from "../platform/logger";
import { pool as sharedPool } from "../db"; // BI_SERVER_ONE_POOL_v718 - one pool for the whole server
import { env } from "../platform/env";
import { requireAuth } from "../platform/auth";

import { badRequest, ok } from "../utils/apiResponse";
import { hasCapability } from "../platform/capabilities";
import { redactActivityRows } from "../lib/crmActivityInput";
import { suppressContacts, suppressCompanies } from "../services/biCrmSuppression"; // BI_SERVER_BLOCK_v820b_CRM_DELETE_SUPPRESSION
import { SYSTEM_TAGS, parseTagFilter, untaggedSql } from "../services/crmUnify/tags"; // BI_SERVER_v856_CRM_UNIFY
import { reachFilterSql } from "../services/crm/reachFilter"; // BI_SERVER_CRM_REACH_FILTER_v1
import { actorFrom, actorParams } from "../lib/crmActor"; // BI_SERVER_CRM_HISTORY_RECYCLE_v1
import { linksFilterSql } from "../services/crm/linksFilter"; // BI_SERVER_LINKS_FILTER_v1

const router = Router();
const pool = sharedPool /* BI_SERVER_ONE_POOL_v718 */;

function requireStaffOrAdmin(req: any, res: any, next: any) {
  const role = String((req.user as { role?: string } | undefined)?.role ?? "").toLowerCase();
  if (role !== "admin" && role !== "staff") {
    return res.status(403).json({ status: "error", error: "STAFF_OR_ADMIN_ONLY" });
  }
  next();
}

/* =========================
   CONTACTS
========================= */
// BI_SERVER_BLOCK_v254_CRM_CONTACTS_ENHANCED_v1
// Search + sort + owner filter + pagination + company_name join.
// The legacy four-column shape (id, full_name, email, phone_e164)
// is preserved; new columns are additive so existing callers
// continue to work without code changes.
/** Marketing = Yes unless the person unsubscribed, bounced, or was taken out of outreach. */
// BI_SERVER_CRM_MARKETING_SORT_FAST_v1 - sorting 5,000+ contacts by this column timed out (503): the old form ran an
// OR-joined EXISTS against every suppression row for every contact. NOT IN over the suppression lists lets Postgres
// build each list once as a hash and look contacts up in it. Same answer: not excluded, and neither the contact nor
// its email is suppressed for email.
// BI_SERVER_MARKETING_ONLY_UNSUBSCRIBES_v1 (Todd 2026-11-30) - every contact is a marketing contact unless they said
// stop: an unsubscribe, a spam report, a "no" reply, or staff adding them to do-not-email at their request. Being off the
// outreach board, a bounce, or a deleted duplicate with the same address no longer makes a contact "No".
export const OPTED_OUT_REASONS_SQL = `('unsubscribe', 'sendgrid_unsubscribe', 'group_unsubscribe', 'sendgrid_group_unsubscribe', 'complaint', 'spamreport', 'spam_report', 'sendgrid_spam_report', 'reply_negative', 'manual', 'imported')`;
export const UNDELIVERABLE_REASONS_SQL = `('bounce', 'sendgrid_bounce', 'hard_bounce', 'dropped', 'blocked')`;
// BI_SERVER_MARKETING_SQL_SPEED_v1 - NOT IN (hashed once per query), not a per-row EXISTS with an OR: the per-row form
// made every CRM page take 7-10 s and page 2 of 500 timed out (503).
export const CONTACT_MARKETING_SQL = `(c.id NOT IN (SELECT s.contact_id FROM bi_suppressions s
     WHERE s.contact_id IS NOT NULL AND s.channel IN ('email', 'all') AND s.reason IN ${OPTED_OUT_REASONS_SQL})
   AND (c.email IS NULL OR lower(c.email) NOT IN (SELECT lower(coalesce(s.email, s.identifier)) FROM bi_suppressions s
     WHERE coalesce(s.email, s.identifier) IS NOT NULL AND s.channel IN ('email', 'all') AND s.reason IN ${OPTED_OUT_REASONS_SQL})))`;
// BI_SERVER_CRM_MARKETING_REASON_v1 - why: the stop request, or (still a marketing contact) an address that bounced.
export const CONTACT_MARKETING_REASON_SQL = `(SELECT CASE WHEN x.reason IN ${UNDELIVERABLE_REASONS_SQL} THEN 'bounced'
                WHEN x.reason IN ('complaint', 'spamreport', 'spam_report', 'sendgrid_spam_report') THEN 'spam'
                WHEN x.reason = 'reply_negative' THEN 'said_no'
                WHEN x.reason = 'manual' THEN 'staff'
                ELSE 'unsubscribed' END
      FROM (SELECT s.reason, s.created_at FROM bi_suppressions s WHERE s.contact_id = c.id AND s.channel IN ('email', 'all')
              AND (s.reason IN ${OPTED_OUT_REASONS_SQL} OR s.reason IN ${UNDELIVERABLE_REASONS_SQL})
            UNION ALL
            SELECT s.reason, s.created_at FROM bi_suppressions s WHERE c.email IS NOT NULL AND lower(coalesce(s.email, s.identifier, '')) = lower(c.email)
              AND s.channel IN ('email', 'all') AND (s.reason IN ${OPTED_OUT_REASONS_SQL} OR s.reason IN ${UNDELIVERABLE_REASONS_SQL})) x
     ORDER BY (x.reason IN ${OPTED_OUT_REASONS_SQL}) DESC, x.created_at DESC LIMIT 1)`;
const CONTACTS_SORT_COLS: Record<string, string> = {
  name: "c.full_name",
  full_name: "c.full_name",
  company_name: "co.legal_name",
  lead_status: "c.outreach_status",
  outreach_status: "c.outreach_status",
  owner_name: "c.outreach_owner_id",
  created_at: "c.created_at",
  // BI_SERVER_CRM_MARKETING_COLUMN_v1 - the same columns, all sortable, as the Financial contact list.
  tags: "NULLIF(lower(array_to_string(coalesce(c.tags, '{}'::text[]), ' ')), '')",
  marketing_contact: CONTACT_MARKETING_SQL,
};

// BI_SERVER_BLOCK_60_MAILBOX_ENGAGEMENT_TEMPLATES_v1
// Per-contact Apollo engagement events (opens/clicks/replies/bounces).
router.get("/crm/contacts/:id/engagement", async (req, res) => {
  const id = String(req.params.id || "").trim();
  if (!id) return badRequest(res, "missing_contact_id");
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  try {
    const r = await pool.query(
      `SELECT id, event_type, source, apollo_message_id, sequence_name, occurred_at, metadata
         FROM bi_crm_engagement_events
        WHERE contact_id = $1
        ORDER BY occurred_at DESC
        LIMIT $2`,
      [id, limit],
    );
    return res.json({ events: r.rows });
  } catch (e) {
    return res.status(500).json({ error: "engagement_query_failed", requestId: logHiddenError(req, e, "engagement_query_failed") });
  }
});

// BI_SERVER_BLOCK_v349_TAG_LIST — distinct tags in use, for the CRM "View by" filter.
router.get("/crm/contacts/tag-list", async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT DISTINCT lower(t) AS tag
         FROM bi_contacts, unnest(COALESCE(tags, '{}'::text[])) AS t
        WHERE converted_to_company_id IS NULL
        ORDER BY lower(t)`, /* BI_SERVER_BLOCK_v812 — case-insensitive so lender/Lender collapse */
    );
    return res.json({ tags: r.rows.map((row: { tag: string }) => row.tag) });
  } catch (e) {
    return res.status(500).json({ error: "tag_list_failed", requestId: logHiddenError(req, e, "tag_list_failed") });
  }
});

router.get("/crm/contacts", async (req, res) => {
  const search =
    typeof req.query.q === "string"
      ? req.query.q.trim()
      : typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";
  const ownerId =
    typeof req.query.owner_id === "string" ? req.query.owner_id.trim() : "";
  const leadStatus =
    typeof req.query.lead_status === "string"
      ? req.query.lead_status.trim()
      : typeof req.query.outreach_status === "string"
        ? req.query.outreach_status.trim()
        : "";
  const page = Math.max(Number(req.query.page) || 1, 1);
  const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 200, 1), 500);
  const offset = (page - 1) * pageSize;

  // Sort whitelist; unknown values fall back to created_at desc.
  const rawSort = typeof req.query.sort === "string" ? req.query.sort : "";
  const [sortColRaw, sortDirRaw] = rawSort.split(":");
  const sortCol = CONTACTS_SORT_COLS[sortColRaw] ?? "c.created_at";
  const sortDir =
    sortDirRaw && sortDirRaw.toLowerCase() === "asc" ? "ASC" : "DESC";

  const where: string[] = ["c.converted_to_company_id IS NULL"];
  const params: unknown[] = [];
  let i = 1;
  if (search) {
    where.push(
      // BI_SERVER_BLOCK_v827_CRM_SEARCH_INCLUDES_TAGS — also search tags.
      `(c.full_name ILIKE $${i} OR c.email ILIKE $${i} OR c.phone_e164 ILIKE $${i} OR co.legal_name ILIKE $${i} OR COALESCE(c.outreach_status,'') ILIKE $${i} OR array_to_string(COALESCE(c.tags,'{}'::text[]), ' ') ILIKE $${i})`,
    );
    params.push(`%${search}%`);
    i++;
  }
  if (ownerId) {
    where.push(`c.outreach_owner_id = $${i++}`);
    params.push(ownerId);
  }
  if (leadStatus) {
    where.push(`c.outreach_status = $${i++}`);
    params.push(leadStatus);
  }
  // BI_SERVER_CRM_MARKETING_FILTER_v1 - the contact list's Marketing filter (same as Boreal Financial's):
  // marketing=yes -> marketing contacts, marketing=no -> non-marketing contacts.
  const marketing = typeof req.query.marketing === "string" ? req.query.marketing.trim().toLowerCase() : "";
  if (marketing === "yes") where.push(CONTACT_MARKETING_SQL);
  else if (marketing === "no") where.push(`NOT ${CONTACT_MARKETING_SQL}`);
  // BI_SERVER_CRM_REACH_FILTER_v1 (Todd 2026-11-29) - ?reach=email|no_email|phone_only|no_phone|missing_either|neither.
  const reachSql = reachFilterSql(typeof req.query.reach === "string" ? req.query.reach : "", "c.email", "c.phone_e164");
  if (reachSql) where.push(reachSql);
  const linksSql = linksFilterSql("contact", req.query.links, "c"); // BI_SERVER_LINKS_FILTER_v1
  if (linksSql) where.push(linksSql);
  const tagsQueryRaw = typeof req.query.tags === "string" ? req.query.tags : "";
  if (tagsQueryRaw) {
    // BI_SERVER_BLOCK_v349_VIEWBY — multi-select (any-of) plus "__none__" = untagged.
    const parts = tagsQueryRaw
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    // BI_SERVER_v856_CRM_UNIFY - tags are matched normalised; untagged = no staff tags (system tags alone still count).
    const sel = parseTagFilter({ tags: parts.join(",") });
    const ors: string[] = [];
    if (sel.tags.length) {
      ors.push(`EXISTS (SELECT 1 FROM unnest(COALESCE(c.tags, '{}'::text[])) t WHERE bi_norm_tag(t) = ANY($${i++}::text[]))`);
      params.push(sel.tags);
    }
    if (sel.untagged) {
      ors.push(untaggedSql("c.tags", i++));
      params.push([...SYSTEM_TAGS]);
    }
    if (ors.length) {
      where.push(`(${ors.join(" OR ")})`);
    }
  }

  // BI_SERVER_CRM_LIST_SPEED_v1 (2026-12-01) - pick the page's contacts first (cheap: filter, sort, offset), then work out
  // the marketing columns for those rows only. Before, the suppression look-ups ran for every row up to the page, so
  // page 5 of 500 took over 10 s and timed out, and a full export of the contacts never finished.
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const sql = `
    WITH page AS (
      SELECT c.id, row_number() OVER (ORDER BY ${sortCol} ${sortDir} NULLS LAST, c.created_at DESC) AS rn
        FROM bi_contacts c
        LEFT JOIN bi_companies co ON co.id = c.company_id
       ${whereSql}
       ORDER BY ${sortCol} ${sortDir} NULLS LAST, c.created_at DESC
       LIMIT ${pageSize}
      OFFSET ${offset}
    )
    SELECT c.id,
           c.full_name,
           c.first_name,
           c.last_name,
           c.email,
           c.phone_e164,
           c.title,
           c.tags,
           c.notes,
           c.outreach_status,
           c.outreach_owner_id,
           c.outreach_updated_at,
           c.company_id,
           COALESCE(NULLIF(btrim(co.legal_name), ''), NULLIF(btrim(c.organization_name), '')) AS company_name,
           ${CONTACT_MARKETING_SQL} AS marketing_contact,
           ${CONTACT_MARKETING_REASON_SQL} AS marketing_block,
           c.created_at
      FROM page p
      JOIN bi_contacts c ON c.id = p.id
      LEFT JOIN bi_companies co ON co.id = c.company_id
     ORDER BY p.rn
  `;
  try {
    // BI_SERVER_BLOCK_v411_CRM_LIST_TOTAL_v1 — return total row count so the
    // portal can paginate (100/page) instead of capping at the default page. Run beside the page query.
    const countSql = `SELECT COUNT(*)::int AS total FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id ${whereSql}`;
    const [r, cr] = await Promise.all([pool.query(sql, params), pool.query(countSql, params)]);
    return res.status(200).json({ status: "ok", data: r.rows, total: cr.rows[0]?.total ?? r.rows.length, page, pageSize });
  } catch (err: any) {
    logger.error({ err }, "bi_crm_contacts_list_failed");
    return res.status(500).json({ error: "list_failed" });
  }
});

// BI_SERVER_BLOCK_v254_CRM_CONTACTS_ENHANCED_v1
// Single-contact detail — drives the upcoming BI contact detail
// page. Returns the same column set as the list, plus a small
// activity_count for the timeline header badge.
router.get("/crm/contacts/:id", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return res.status(400).json({ error: "id_required" });
  try {
    const r = await pool.query(
      `SELECT c.id,
              c.full_name,
              c.first_name,
              c.last_name,
              c.email,
              c.phone_e164,
              c.title,
              c.tags,
              c.notes,
              c.outreach_status,
              c.outreach_owner_id,
              c.outreach_updated_at,
              c.company_id,
              co.legal_name AS company_name,
              co.operating_name AS company_operating_name,
              c.created_at,
              (SELECT COUNT(*)::int FROM bi_contact_activity a WHERE a.contact_id = c.id) AS activity_count
         FROM bi_contacts c
         LEFT JOIN bi_companies co ON co.id = c.company_id
        WHERE c.id = $1
        LIMIT 1`,
      [id],
    );
    if (!r.rows[0]) return res.status(404).json({ error: "not_found" });
    return ok(res, r.rows[0]);
  } catch (err: any) {
    logger.error({ err, id }, "bi_crm_contact_get_failed");
    return res.status(500).json({ error: "get_failed" });
  }
});

// BI_SERVER_BLOCK_v255_CRM_CONTACTS_EDIT_DELETE_SMS_v1
// General-purpose contact PATCH. Distinct from the v251 outreach
// PATCH at /crm/outreach/contacts/:id which handles outreach_status
// + outreach_owner_id and auto-logs status_change activity. This
// endpoint covers identity fields: full_name, email, phone_e164,
// title, notes. Pass `null` to clear a field. Unknown fields are
// ignored. Empty body returns no_op.
function v255NormPhone(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  if (!s) return null;
  const digits = s.replace(/[^\d+]/g, "");
  if (/^\+\d{8,15}$/.test(digits)) return digits;
  if (/^\d{10}$/.test(digits)) return `+1${digits}`;
  if (/^1\d{10}$/.test(digits)) return `+${digits}`;
  return digits || null;
}

function v255S(v: unknown, max = 1000): string | null {
  if (v === null) return null;
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, max);
  return t.length ? t : null;
}

router.patch("/crm/contacts/:id", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return res.status(400).json({ error: "id_required" });
  const b: Record<string, unknown> = (req.body ?? {}) as Record<string, unknown>;

  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  if (b.full_name !== undefined) {
    sets.push(`full_name = $${i++}`);
    params.push(v255S(b.full_name, 200));
  }
  if (b.first_name !== undefined) {
    sets.push(`first_name = $${i++}`);
    params.push(v255S(b.first_name, 100));
  }
  if (b.last_name !== undefined) {
    sets.push(`last_name = $${i++}`);
    params.push(v255S(b.last_name, 100));
  }
  if (b.email !== undefined) {
    const email = b.email === null ? null : v255S(b.email, 200);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "invalid_email" });
    }
    sets.push(`email = $${i++}`);
    params.push(email ? email.toLowerCase() : null);
  }
  if (b.phone_e164 !== undefined || b.phone !== undefined) {
    const phone = v255NormPhone(b.phone_e164 ?? b.phone);
    sets.push(`phone_e164 = $${i++}`);
    params.push(phone);
  }
  if (b.title !== undefined) {
    sets.push(`title = $${i++}`);
    params.push(v255S(b.title, 200));
  }
  if (b.notes !== undefined) {
    sets.push(`notes = $${i++}`);
    params.push(v255S(b.notes, 8000));
  }
  if (b.company_id !== undefined) {
    const companyId = b.company_id === null ? null : v255S(b.company_id);
    sets.push(`company_id = $${i++}`);
    params.push(companyId);
  }
  if (b.tags !== undefined) {
    if (b.tags === null) {
      // BI_SERVER_BLOCK_v785_TAG_PATCH_FIX — clearing tags must write an empty
      // text[] (a null param to a text[] column 500s as "patch_failed").
      sets.push(`tags = $${i++}::text[]`);
      params.push([]);
    } else if (Array.isArray(b.tags)) {
      // BI_SERVER_BLOCK_v785_TAG_PATCH_FIX — lowercase + dedupe so "lender" and
      // "Lender" collapse to one canonical tag (no more case-duplicate filters).
      const tags = Array.from(new Set(
        b.tags
          .map((t) => (typeof t === "string" ? t.trim().toLowerCase() : ""))
          .filter((t) => t.length > 0 && t.length <= 60)
      )).slice(0, 20);
      sets.push(`tags = $${i++}::text[]`);
      params.push(tags);
    } else {
      return res.status(400).json({ error: "tags_must_be_array_or_null" });
    }
  }

  if (sets.length === 0) {
    return res.json({ ok: true, no_op: true });
  }
  sets.push(`updated_at = NOW()`);
  params.push(id, ...actorParams(req)); // BI_SERVER_CRM_HISTORY_RECYCLE_v1 - who changed it

  try {
    const r = await pool.query(
      `UPDATE bi_contacts SET ${sets.join(", ")} FROM ${actorFrom(i + 1)} WHERE bi_contacts.id = $${i} RETURNING bi_contacts.id`,
      params,
    );
    if (!r.rows[0]) return res.status(404).json({ error: "not_found" });
    return res.json({ ok: true });
  } catch (err: any) {
    // Surface FK / unique constraint violations distinctly.
    if (typeof err?.message === "string" && err.message.includes("bi_companies")) {
      return res.status(400).json({ error: "company_not_found" });
    }
    logger.error({ err, id }, "bi_crm_contact_patch_failed");
    return res.status(500).json({ error: "patch_failed" });
  }
});

// BI_SERVER_BLOCK_v255_CRM_CONTACTS_EDIT_DELETE_SMS_v1
// DELETE a contact. bi_contact_activity has ON DELETE CASCADE
// from v251 so timeline rows are removed automatically. Other
// tables (bi_apollo_enrichment, bi_apollo_enrollment from v253)
// also cascade. Apollo state in the cloud is NOT cleaned up here;
// a future block can add a webhook + soft-delete if Apollo offers
// a contact-unsubscribe API.
router.delete("/crm/contacts/:id", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return res.status(400).json({ error: "id_required" });
  try {
    await suppressContacts(pool, [id]); // BI_SERVER_BLOCK_v820b_CRM_DELETE_SUPPRESSION
    const r = await pool.query(
      `DELETE FROM bi_contacts USING ${actorFrom(2)} WHERE bi_contacts.id = $1 RETURNING bi_contacts.id`,
      [id, ...actorParams(req)], // BI_SERVER_CRM_HISTORY_RECYCLE_v1 - kept 30 days in Recently deleted
    );
    if (!r.rows[0]) return res.status(404).json({ error: "not_found" });
    return res.json({ ok: true });
  } catch (err: any) {
    // BI_CRM_DELETE_FIX_v1 - a bare delete_failed hid a foreign-key violation
    // for months. Return the Postgres code so the blocking table is nameable.
    // BI_SERVER_v789_NO_ERR_MESSAGE - constraint names stay in the log; the client gets the request id.
    logger.error({ err, id, code: err?.code, constraint: err?.constraint }, "bi_crm_contact_delete_failed");
    return res.status(500).json({ error: "delete_failed", detail: err?.code ?? null, requestId: req.id });
  }
});

// BI_SERVER_BLOCK_v255_CRM_CONTACTS_EDIT_DELETE_SMS_v1
// POST /crm/contacts/:id/sms — staff sends a free-text SMS to a
// contact. Logs an 'sms' activity row regardless of outcome.
// Reuses sendOutreachSms from v252.
// BI_CRM_DELETE_FIX_v1
// The portal has shipped a company delete button and a bulk-delete button since
// v251; neither endpoint existed, so both silently 404'd.
router.delete("/crm/companies/:id", requireAuth, requireStaffOrAdmin, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return res.status(400).json({ error: "id_required" });
  try {
    // Contacts outlive their company: detach rather than delete people.
    // BI_SERVER_CRM_HISTORY_RECYCLE_v1 - the delete itself unlinks the contacts (ON DELETE SET NULL is recorded so a
    // restore links them back); the explicit unlink stays for databases without that foreign key.
    const r = await pool.query(`DELETE FROM bi_companies USING ${actorFrom(2)} WHERE bi_companies.id = $1 RETURNING bi_companies.id`, [id, ...actorParams(req)]);
    await pool.query(`UPDATE bi_contacts SET company_id = NULL WHERE company_id = $1`, [id]);
    if (!r.rows[0]) return res.status(404).json({ error: "not_found" });
    return res.json({ ok: true });
  } catch (err: any) {
    logger.error({ err, id }, "bi_crm_company_delete_failed");
    return res.status(500).json({ error: "delete_failed", detail: err?.code ?? null });
  }
});

router.post("/crm/companies/bulk-delete", requireAuth, requireStaffOrAdmin, async (req, res) => {
  const raw = (req.body as any)?.ids;
  const ids = Array.isArray(raw) ? raw.filter((x) => typeof x === "string" && x.length > 0) : [];
  if (ids.length === 0) return res.status(400).json({ error: "ids_required" });
  try {
    // BI_SERVER_v914_PARTIAL_BULK_DELETE - companies on an application stay; their contacts are kept (unlinked).
    const plan = await planCompanyDelete(pool, ids);
    if (!plan.deletable.length) return res.status(409).json({ error: "fk_protected", protectedIds: plan.skipped.map((x) => x.id), skipped: plan.skipped });
    await suppressCompanies(pool, plan.deletable); // BI_SERVER_BLOCK_v820b_CRM_DELETE_SUPPRESSION
    const r = await pool.query(`DELETE FROM bi_companies USING ${actorFrom(2)} WHERE bi_companies.id = ANY($1::uuid[]) RETURNING bi_companies.id`, [plan.deletable, ...actorParams(req)]); // BI_SERVER_CRM_HISTORY_RECYCLE_v1
    await pool.query(`UPDATE bi_contacts SET company_id = NULL WHERE company_id = ANY($1::uuid[])`, [plan.deletable]);
    return res.json({ ok: true, deleted: r.rowCount ?? 0, requested: ids.length, protectedIds: plan.skipped.map((x) => x.id), skipped: plan.skipped });
  } catch (err: any) {
    logger.error({ err, count: ids.length }, "bi_crm_company_bulk_delete_failed");
    return res.status(500).json({ error: "delete_failed", detail: err?.code ?? null });
  }
});

router.post("/crm/contacts/:id/sms", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return res.status(400).json({ error: "id_required" });
  const actor = ((req as any).user ?? {}) as { staffUserId?: string };
  const staffId = typeof actor.staffUserId === "string" ? actor.staffUserId : null;
  if (!staffId) return res.status(400).json({ error: "no_staff_user_id" });

  const bodyText = v255S((req.body as any)?.body, 1000);
  if (!bodyText) return res.status(400).json({ error: "body_required" });

  let contactPhone: string | null = null;
  try {
    const cr = await pool.query<{ phone_e164: string | null }>(
      `SELECT phone_e164 FROM bi_contacts WHERE id = $1 LIMIT 1`,
      [id],
    );
    if (!cr.rows[0]) return res.status(404).json({ error: "not_found" });
    contactPhone = cr.rows[0].phone_e164;
  } catch (err: any) {
    logger.error({ err, id }, "bi_crm_contact_sms_lookup_failed");
    return res.status(500).json({ error: "lookup_failed" });
  }
  if (!contactPhone) return res.status(400).json({ error: "contact_has_no_phone" });

  // Lazy import to keep the route file free of top-level Twilio
  // dependency for environments that don't ship Twilio at all.
  const { sendOutreachSms } = await import("../services/smsService");

  let sid: string | null = null;
  let smsOk = false;
  let smsError: string | null = null;
  try {
    const r = await sendOutreachSms(contactPhone, bodyText);
    sid = r.sid;
    smsOk = true;
  } catch (err: any) {
    // BI_SERVER_v789_NO_ERR_MESSAGE - the provider text is logged, never stored in meta
    // (the activity/timeline GETs return meta to the portal).
    smsError = "sms_failed";
    logger.error({ err, to: contactPhone }, "bi_crm_contact_sms_failed");
  }

  try {
    await pool.query(
      `INSERT INTO bi_contact_activity
         (id, contact_id, actor_id, event_type, outcome, body, meta)
       VALUES (gen_random_uuid(), $1, $2, 'sms', $3, $4, $5::jsonb)`,
      [
        id,
        staffId,
        smsOk ? "sent" : "failed",
        bodyText,
        JSON.stringify({ sid, kind: "manual", error: smsError }),
      ],
    );
  } catch (err: any) {
    logger.error({ err, id }, "bi_crm_contact_sms_log_failed");
  }

  if (!smsOk) {
    return res.status(502).json({ error: "sms_failed", requestId: req.id }); // v789: provider detail is logged above, not returned
  }
  return res.json({ ok: true, sid });
});

/* =========================
   REFERRERS
========================= */
router.get("/crm/referrers", async (_req, res) => {
  const result = await pool.query(`
    SELECT id, full_name, company_name, agreement_status
    FROM bi_referrers
    ORDER BY created_at DESC
  `);

  ok(res, result.rows);
});

// BI_SERVER_BLOCK_v256_CRM_COMPANIES_v1
// Companies list with search + sort + pagination. Same shape as
// v254 contacts list. owner_id is left as a placeholder — bi_companies
// doesn't have an owner column today; if marketing wants per-company
// staff ownership it lands as a one-line column add later.
const COMPANIES_SORT_COLS: Record<string, string> = {
  name: "legal_name",
  legal_name: "legal_name",
  industry: "industry",
  owner_name: "owner_id",
  created_at: "created_at",
};

router.get("/crm/companies", async (req, res) => {
  const search =
    typeof req.query.q === "string"
      ? req.query.q.trim()
      : typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";
  const industry =
    typeof req.query.industry === "string" ? req.query.industry.trim() : "";
  const page = Math.max(Number(req.query.page) || 1, 1);
  const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 200, 1), 500);
  const offset = (page - 1) * pageSize;

  const rawSort = typeof req.query.sort === "string" ? req.query.sort : "";
  const [sortColRaw, sortDirRaw] = rawSort.split(":");
  const sortCol = COMPANIES_SORT_COLS[sortColRaw] ?? "created_at";
  const sortDir =
    sortDirRaw && sortDirRaw.toLowerCase() === "asc" ? "ASC" : "DESC";

  const where: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  if (search) {
    where.push(
      // BI_SERVER_BLOCK_v827_CRM_SEARCH_INCLUDES_TAGS — also search tags.
      // CRM_UNIFIED_SEARCH — name/business no./industry/location/tags.
      `(legal_name ILIKE $${i} OR operating_name ILIKE $${i} OR business_number ILIKE $${i} OR COALESCE(industry,'') ILIKE $${i} OR COALESCE(city,'') ILIKE $${i} OR COALESCE(province,'') ILIKE $${i} OR array_to_string(COALESCE(tags,'{}'::text[]), ' ') ILIKE $${i})`,
    );
    params.push(`%${search}%`);
    i++;
  }
  if (industry) {
    where.push(`industry = $${i++}`);
    params.push(industry);
  }
  const ownerId =
    typeof req.query.owner_id === "string" ? req.query.owner_id.trim() : "";
  if (ownerId) {
    where.push(`owner_id = $${i++}`);
    params.push(ownerId);
  }
  // BI_SERVER_v856_CRM_UNIFY - ?tags=a,b (any of) or ?tag=, and __none__ = no staff tags.
  const coTags = parseTagFilter(req.query as Record<string, unknown>);
  if (coTags.tags.length || coTags.untagged) {
    const ors: string[] = [];
    if (coTags.tags.length) {
      ors.push(`EXISTS (SELECT 1 FROM unnest(COALESCE(tags,'{}'::text[])) t WHERE bi_norm_tag(t) = ANY($${i++}::text[]))`);
      params.push(coTags.tags);
    }
    if (coTags.untagged) {
      ors.push(untaggedSql("tags", i++));
      params.push([...SYSTEM_TAGS]);
    }
    where.push(`(${ors.join(" OR ")})`);
  }
  const coLinks = linksFilterSql("company", req.query.links, "bi_companies"); // BI_SERVER_LINKS_FILTER_v1
  if (coLinks) where.push(coLinks);

  const sql = `
    SELECT id,
           legal_name,
           operating_name,
           business_number,
           address_line1,
           city,
           province,
           postal_code,
           industry,
           owner_id,
           coalesce(tags, '{}'::text[]) AS tags,
           created_at,
           (SELECT COUNT(*)::int FROM bi_contacts c WHERE c.company_id = bi_companies.id) AS contact_count
      FROM bi_companies
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY ${sortCol} ${sortDir}
     LIMIT ${pageSize}
     OFFSET ${offset}
  `;
  try {
    const r = await pool.query(sql, params);
    // BI_SERVER_BLOCK_v411_CRM_LIST_TOTAL_v1
    const countSql = `SELECT COUNT(*)::int AS total FROM bi_companies ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
    const cr = await pool.query(countSql, params);
    return res.status(200).json({ status: "ok", data: r.rows, total: cr.rows[0]?.total ?? r.rows.length, page, pageSize });
  } catch (err: any) {
    logger.error({ err }, "bi_crm_companies_list_failed");
    return res.status(500).json({ error: "list_failed" });
  }
});

// BI_SERVER_BLOCK_v256_CRM_COMPANIES_v1
// Detail endpoint with three rollups in one round trip: the
// company row itself, contacts at that company, and applications
// where the company is the applicant. application_count and
// contact_count badges drive the portal header.
router.get("/crm/companies/:id", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return res.status(400).json({ error: "id_required" });
  try {
    const co = await pool.query(
      `SELECT id, legal_name, operating_name, business_number,
              address_line1, city, province, postal_code, industry,
              created_at,
              (SELECT COUNT(*)::int FROM bi_contacts c WHERE c.company_id = bi_companies.id) AS contact_count,
              (SELECT COUNT(*)::int FROM bi_applications a WHERE a.company_id = bi_companies.id) AS application_count
         FROM bi_companies
        WHERE id = $1
        LIMIT 1`,
      [id],
    );
    if (!co.rows[0]) return res.status(404).json({ error: "not_found" });

    const contacts = await pool.query(
      `SELECT id, full_name, email, phone_e164, title, outreach_status, created_at
         FROM bi_contacts
        WHERE company_id = $1
        ORDER BY full_name ASC
        LIMIT 200`,
      [id],
    );

    // bi_applications may exist in multiple shapes across schemas;
    // select the minimal columns the portal needs.
    let applications: Array<Record<string, unknown>> = [];
    try {
      const apps = await pool.query(
        `SELECT id, application_code, stage, status, created_at
           FROM bi_applications
          WHERE company_id = $1
          ORDER BY created_at DESC
          LIMIT 200`,
        [id],
      );
      applications = apps.rows;
    } catch {
      // Older schemas may not have company_id on bi_applications.
      applications = [];
    }

    return ok(res, {
      company: co.rows[0],
      contacts: contacts.rows,
      applications,
    });
  } catch (err: any) {
    logger.error({ err, id }, "bi_crm_company_get_failed");
    return res.status(500).json({ error: "get_failed" });
  }
});

// BI_SERVER_BLOCK_v256_CRM_COMPANIES_v1
// POST /crm/companies — create a new company. legal_name required;
// everything else optional. Returns the new row id.
router.post("/crm/companies", async (req, res) => {
  const b: Record<string, unknown> = (req.body ?? {}) as Record<string, unknown>;
  const legalName =
    typeof b.legal_name === "string" ? b.legal_name.trim().slice(0, 200) : "";
  if (!legalName) return res.status(400).json({ error: "legal_name_required" });

  const operatingName =
    b.operating_name === null ? null :
    typeof b.operating_name === "string" ? b.operating_name.trim().slice(0, 200) || null : null;
  const businessNumber =
    b.business_number === null ? null :
    typeof b.business_number === "string" ? b.business_number.trim().slice(0, 50) || null : null;
  const addressLine1 =
    b.address_line1 === null ? null :
    typeof b.address_line1 === "string" ? b.address_line1.trim().slice(0, 200) || null : null;
  const city =
    b.city === null ? null :
    typeof b.city === "string" ? b.city.trim().slice(0, 100) || null : null;
  const province =
    b.province === null ? null :
    typeof b.province === "string" ? b.province.trim().slice(0, 50) || null : null;
  const postalCode =
    b.postal_code === null ? null :
    typeof b.postal_code === "string" ? b.postal_code.trim().slice(0, 20) || null : null;
  const industry =
    b.industry === null ? null :
    typeof b.industry === "string" ? b.industry.trim().slice(0, 200) || null : null;

  try {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO bi_companies
         (legal_name, operating_name, business_number, address_line1, city, province, postal_code, industry)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [legalName, operatingName, businessNumber, addressLine1, city, province, postalCode, industry],
    );
    return res.status(201).json({ ok: true, id: r.rows[0].id });
  } catch (err: any) {
    logger.error({ err }, "bi_crm_company_create_failed");
    return res.status(500).json({ error: "create_failed" });
  }
});

// BI_SERVER_BLOCK_v256_CRM_COMPANIES_v1
// PATCH /crm/companies/:id — general-purpose company update.
// Send `null` to clear a field. Unknown fields ignored. Empty
// body returns no_op.
function v256S(v: unknown, max = 200): string | null {
  if (v === null) return null;
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, max);
  return t.length ? t : null;
}

router.patch("/crm/companies/:id", async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!id) return res.status(400).json({ error: "id_required" });
  const b: Record<string, unknown> = (req.body ?? {}) as Record<string, unknown>;

  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  const cols: Array<[string, number]> = [
    ["legal_name", 200],
    ["operating_name", 200],
    ["business_number", 50],
    ["address_line1", 200],
    ["city", 100],
    ["province", 50],
    ["postal_code", 20],
    ["industry", 200],
  ];
  for (const [col, max] of cols) {
    if (b[col] === undefined) continue;
    const val = b[col] === null ? null : v256S(b[col], max);
    if (col === "legal_name" && val === null) {
      return res.status(400).json({ error: "legal_name_required" });
    }
    sets.push(`${col} = $${i++}`);
    params.push(val);
  }

  if (sets.length === 0) {
    return res.json({ ok: true, no_op: true });
  }
  params.push(id, ...actorParams(req)); // BI_SERVER_CRM_HISTORY_RECYCLE_v1
  try {
    const r = await pool.query(
      `UPDATE bi_companies SET ${sets.join(", ")} FROM ${actorFrom(i + 1)} WHERE bi_companies.id = $${i} RETURNING bi_companies.id`,
      params,
    );
    if (!r.rows[0]) return res.status(404).json({ error: "not_found" });
    return res.json({ ok: true });
  } catch (err: any) {
    logger.error({ err, id }, "bi_crm_company_patch_failed");
    return res.status(500).json({ error: "patch_failed" });
  }
});

/* =========================
   LENDERS
========================= */
router.get("/crm/lenders", async (_req, res) => {
  const result = await pool.query(`
    -- BI_SERVER_BLOCK_v157_BF_JWT_INTEROP_AND_CRM_FIX_v1
    -- bi_lenders has contact_full_name, not rep_full_name. The
    -- old column name caused /api/v1/bi/crm/lenders to 500 on
    -- every call from the BI silo CRM page.
    SELECT id, contact_full_name, company_name
    FROM bi_lenders
    ORDER BY created_at DESC
  `);

  ok(res, result.rows);
});


// GET /api/v1/bi/crm/contacts/:id/timeline
// Mirrors the BF-Server timeline fix from Block 32. Unions BI
// CRM activity (bi_contact_activity, post-v251) with comms-side
// events. Today bi_communications_messages and bi_call_logs may
// not exist in this silo (BI comms still piggybacks on BF-Server
// per the user direction), so the query gracefully returns just
// the bi_contact_activity rows when the comms tables are absent.
// BI_SERVER_CONTACT_ACTIVITY_RECONCILE_v1
router.get("/crm/contacts/:id/timeline", async (req, res) => {
  try {
    const id = String(req.params.id);
    const r = await pool.query(
      `SELECT id,
              contact_id,
              occurred_at,
              created_at,
              event_type,
              outcome,
              body,
              meta,
              actor_id,
              actor_name
         FROM bi_contact_activity
        WHERE contact_id = $1
        ORDER BY occurred_at DESC
        LIMIT 200`,
      [id],
    );
    return res.json({ events: redactActivityRows(r.rows) });
  } catch (err) {
    logger.error({ err }, "bi.contacts.timeline.failed");
    return res.status(500).json({ error: { code: "internal", message: "Failed to load timeline" } });
  }
});


router.post("/crm/contacts/bulk-update", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const ids: string[] = Array.isArray(req.body?.contact_ids) ? req.body.contact_ids : [];
  const set = req.body?.set ?? {};
  await pool.query(`UPDATE bi_contacts SET outreach_stage = COALESCE($1,outreach_stage), owner_user_id = COALESCE($2,owner_user_id), tags = COALESCE(array(SELECT DISTINCT unnest(COALESCE(tags,'{}'::text[]) || $3::text[])), tags) WHERE id = ANY($4::uuid[])`, [set.outreach_stage ?? null, set.owner_user_id ?? null, Array.isArray(set.add_tags) ? set.add_tags : [], ids]);
  return res.json({ ok: true, updated: ids.length });
});

// BI_SERVER_CONTACT_ACTIVITY_RECONCILE_v1
router.get("/crm/contacts/:id/activity", async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT a.*, p.email AS actor_email
         FROM bi_contact_activity a
         LEFT JOIN bi_staff_profile p ON p.staff_user_id::text = a.actor_id
        WHERE a.contact_id = $1
        ORDER BY a.occurred_at DESC`,
      [req.params.id],
    );
    return res.json({ items: redactActivityRows(r.rows) });
  } catch (err) {
    logger.error({ err }, "bi.contacts.activity.failed");
    return res.status(500).json({ error: { code: "internal", message: "Failed to load activity" } });
  }
});

router.post("/crm/contacts/bulk-delete", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === "string") : [];
  if (ids.length === 0) return res.status(400).json({ error: "ids_required" });
  try {
    // BI_SERVER_v914_PARTIAL_BULK_DELETE - delete what can go; report the rest with the reason.
    const plan = await planContactDelete(pool, ids);
    if (!plan.deletable.length) return res.status(409).json({ error: "fk_protected", protectedIds: plan.skipped.map((x) => x.id), skipped: plan.skipped });
    await suppressContacts(pool, plan.deletable); // BI_SERVER_BLOCK_v820b_CRM_DELETE_SUPPRESSION
    await clearContactSendHistory(pool, plan.deletable);
    const out = await pool.query(`DELETE FROM bi_contacts USING ${actorFrom(2)} WHERE bi_contacts.id = ANY($1::uuid[])`, [plan.deletable, ...actorParams(req)]); // BI_SERVER_CRM_HISTORY_RECYCLE_v1
    return res.json({ ok: true, deleted: out.rowCount ?? 0, protectedIds: plan.skipped.map((x) => x.id), skipped: plan.skipped });
  } catch (err: any) {
    logger.error({ err, count: ids.length }, "bi_crm_contact_bulk_delete_failed");
    return res.status(500).json({ error: "delete_failed", detail: err?.code ?? null });
  }
});

// BF_SERVER_BLOCK_v808_BI_ASSIGN_CREATE — assign owner to many contacts. Writes the CANONICAL
// outreach_owner_id (NOT the legacy owner_user_id used by bulk-update). owner_id null = unassign.
router.post("/crm/contacts/bulk-assign", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === "string") : [];
  if (ids.length === 0) return res.status(400).json({ error: "ids_required" });
  const ownerId = typeof req.body?.owner_id === "string" && req.body.owner_id.trim() ? req.body.owner_id.trim() : null;
  await pool.query(
    `UPDATE bi_contacts SET outreach_owner_id = $1, outreach_updated_at = NOW() WHERE id = ANY($2::uuid[])`,
    [ownerId, ids],
  );
  return res.json({ ok: true, assigned: ids.length });
});

// BF_SERVER_BLOCK_v808_BI_ASSIGN_CREATE — manually create a BI contact (BF parity). Columns and
// default outreach_status mirror the outreach importer insert exactly.
router.post("/crm/contacts", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const b = (req.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const fullName = str(b.full_name);
  const email = str(b.email);
  const phone = str(b.phone_e164);
  if (!fullName && !email && !phone) return res.status(400).json({ error: "name_email_or_phone_required" });
  const tags = Array.from(new Set(Array.isArray(b.tags) ? (b.tags as unknown[]).filter((t): t is string => typeof t === "string").map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0) : [])); // BI_SERVER_BLOCK_v812 — lowercase + dedupe
  const ownerId = str(b.outreach_owner_id);
  const ins = await pool.query<{ id: string }>(
    `INSERT INTO bi_contacts
       (company_id, full_name, email, phone_e164, tags,
        title, notes, outreach_status, outreach_owner_id, outreach_updated_at)
     VALUES (NULL, $1, $2, $3, $4::text[], $5, $6, 'cold', $7, NOW())
     RETURNING id`,
    [fullName, email, phone, tags, str(b.title), str(b.notes), ownerId],
  );
  return res.status(201).json({ ok: true, id: ins.rows[0].id });
});

router.post("/crm/contacts/bulk-tag", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === "string") : [];
  const tag = typeof req.body?.tag === "string" ? req.body.tag.trim().toLowerCase() : ""; // BI_SERVER_BLOCK_v812 — lowercase tags
  if (ids.length === 0 || !tag) return res.status(400).json({ error: "ids_and_tag_required" });
  await pool.query(`UPDATE bi_contacts SET tags = array(SELECT DISTINCT unnest(COALESCE(tags,'{}'::text[]) || $1::text[])) WHERE id = ANY($2::uuid[])`, [[tag], ids]);
  return res.json({ ok: true, tagged: ids.length });
});

router.post("/crm/companies/bulk-delete", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === "string") : [];
  if (ids.length === 0) return res.status(400).json({ error: "ids_required" });
  await suppressCompanies(pool, ids); // BI_SERVER_BLOCK_v820b_CRM_DELETE_SUPPRESSION
  await pool.query(`DELETE FROM bi_companies WHERE id = ANY($1::uuid[])`, [ids]);
  return res.json({ ok: true, deleted: ids.length });
});

router.post("/crm/companies/bulk-tag", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === "string") : [];
  const tag = typeof req.body?.tag === "string" ? req.body.tag.trim().toLowerCase() : ""; // BI_SERVER_BLOCK_v812 — lowercase tags
  if (ids.length === 0 || !tag) return res.status(400).json({ error: "ids_and_tag_required" });
  await pool.query(`UPDATE bi_companies SET tags = array(SELECT DISTINCT unnest(COALESCE(tags,'{}'::text[]) || $1::text[])) WHERE id = ANY($2::uuid[])`, [[tag], ids]);
  return res.json({ ok: true, tagged: ids.length });
});

// CRM_COMPANY_BULK_ASSIGN — assign a staff owner to many companies (parity w/ contacts).
router.post("/crm/companies/bulk-assign", async (req, res) => {
  if (!hasCapability((req as any).user, "marketing:outreach")) return res.status(403).json({ error: "forbidden" });
  const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === "string") : [];
  const ownerId = typeof req.body?.owner_id === "string" && req.body.owner_id.trim() ? req.body.owner_id.trim() : null;
  if (ids.length === 0) return res.status(400).json({ error: "ids_required" });
  await pool.query(`UPDATE bi_companies SET owner_id = $1 WHERE id = ANY($2::uuid[])`, [ownerId, ids]);
  return res.json({ ok: true, assigned: ids.length });
});

export default router;
