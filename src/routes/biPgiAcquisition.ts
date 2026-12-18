import { reviewBf } from "../services/acquisition/bfEvents";
import { bfCapabilities } from "../services/acquisition/providers";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { pool } from "../db";
import { requireStaffUser } from "../middleware/requireStaffUser";
import { bearerFrom, dedicatedServiceSecret, verifyBiToken } from "../platform/serviceTokens";
import {
  campaignLink,
  notification,
  receiveNotice,
  recordVisit,
  transaction,
  visit,
} from "../services/acquisition/events";
import { backfillHistory } from "../services/acquisition/history";
import { live, permitted, prospectSql } from "../services/acquisition/policy";
import { evaluate } from "../workers/pgiAcquisition";
import { syncRegister } from "../services/pgiRegister/register";

export const acquisitionService = Router();
export const acquisitionStaff = Router();

function authorize(source: "bi-website" | "bf-server", scope: string): RequestHandler {
  return (req, res, next) => {
    const secret = source === "bf-server" ? dedicatedServiceSecret() : process.env.PGI_WEBSITE_SECRET;
    const c = secret && verifyBiToken(bearerFrom(req) ?? "", secret);
    if (!c) return res.sendStatus(401);
    if (
      c.kind !== "service" ||
      c.iss !== source ||
      c.source !== source ||
      c.silo !== "BI" ||
      c.aud !== "bi-server" ||
      req.header("X-Silo") !== "BI" ||
      c.scope !== scope ||
      !c.exp ||
      !c.iat ||
      c.exp - c.iat > 300 ||
      c.iat > Date.now() / 1000 + 5
    )
      return res.sendStatus(403);
    if (process.env.PGI_EVENTS_ENABLED !== "true") return res.sendStatus(503);
    next();
  };
}
acquisitionService.post("/notification", authorize("bf-server", "bi:pgi:notify"), async (req, res) => {
  const input = notification.safeParse(req.body);
  if (!input.success) return res.sendStatus(400);
  const result = await receiveNotice(pool, input.data);
  res.status(result === "unmatched" ? 422 : 200).json({ result });
});
acquisitionService.post("/visit", authorize("bi-website", "bi:pgi:visit"), async (req, res) => {
  const input = visit.safeParse(req.body);
  if (!input.success) return res.sendStatus(400);
  await recordVisit(pool, input.data);
  // Do not provide a token or identity oracle.
  res.sendStatus(204);
});

acquisitionStaff.use(requireStaffUser);
acquisitionStaff.use((req, res, next) => {
  if ((req.header("X-Silo") ?? "BI") !== "BI" || ((req.user as any).silo ?? "BI") !== "BI")
    return res.sendStatus(403);
  next();
});
acquisitionStaff.get("/capabilities", (_req, res) => res.json(bfCapabilities));
acquisitionStaff.get("/contacts/:id/bookings", async (req, res) => {
  if (!z.uuid().safeParse(req.params.id).success) return res.sendStatus(400);
  const result = await pool.query(
    `SELECT id,source,kind,occurred_at,details->>'start' AS starts_at,
     details->>'end' AS ends_at,details->>'duration' AS minutes,details->>'meeting' AS meeting
     FROM bi_pgi_bf_bookings WHERE contact_id=$1 ORDER BY occurred_at DESC LIMIT 100`,
    [req.params.id],
  );
  res.set("Cache-Control", "no-store").json(result.rows);
});
acquisitionStaff.get("/queue", async (req, res) => {
  const user = req.user as any;
  const admin = ["admin", "owner"].includes(String(user.role).toLowerCase());
  const rows = await pool.query(
    `SELECT j.id,j.company_id,j.contact_id,j.channel,j.owner_id,j.state,j.attempts,j.error,j.payload,j.updated_at
 FROM bi_pgi_outbox j WHERE j.state NOT IN ('cancelled','done') AND j.rep_id IS NULL AND
 ($1 OR owner_id=$2 OR owner_id IS NULL) ORDER BY j.updated_at DESC LIMIT 500`,
    [admin, user.staffUserId],
  );
  res.set("Cache-Control", "no-store").json(rows.rows);
});
// Lock and revalidate before a person acts. A handoff delegates work only.
// The original rep is retained on the company, evidence and register.
for (const operation of ["claim", "complete"]) {
  acquisitionStaff.post(`/queue/:id/${operation}`, async (req, res) => {
    if (!z.uuid().safeParse(req.params.id).success) return res.sendStatus(400);
    const actor = (req.user as any).staffUserId;
    if (!actor) return res.sendStatus(403);
    const status = await transaction(pool, async (db) => {
      const job = (
        await db.query(
          `SELECT * FROM bi_pgi_outbox WHERE id=$1 AND state='manual'
        AND rep_id IS NULL AND (owner_id IS NULL OR owner_id=$2) FOR UPDATE`,
          [req.params.id, actor],
        )
      ).rows[0];
      if (!job) return 404;
      if (operation === "complete" && job.owner_id !== actor) return 409;
      if (job.channel === "linkedin") {
        const c = (await db.query(prospectSql + " WHERE c.id=$2 FOR UPDATE OF c", [null, job.contact_id])).rows[0];
        if (
          !live() ||
          !c ||
          c.company_id !== job.company_id ||
          !permitted(c, "linkedin") ||
          (c.owner_id && actor !== c.owner_id) ||
          (c.connection_owner && actor !== c.connection_owner)
        )
          return 409;
      }
      await db.query("UPDATE bi_pgi_outbox SET state=$2,owner_id=$3,updated_at=now() WHERE id=$1", [
        job.id,
        operation === "complete" ? "done" : "manual",
        actor,
      ]);
      return 204;
    });
    res.sendStatus(status);
  });
}
acquisitionStaff.get("/contacts/:id/evidence", async (req, res) => {
  if (!z.uuid().safeParse(req.params.id).success) return res.sendStatus(400);
  res.set("Cache-Control", "no-store").json(
    (
      await pool.query(
        `SELECT id,company_id,contact_id,rep_id,source,account,
  channel,kind,occurred_at,received_at,verified,qualifying,reason,campaign,message_id,consent,audit
  FROM bi_pgi_evidence WHERE contact_id=$1 ORDER BY occurred_at DESC LIMIT 500`,
        [req.params.id],
      )
    ).rows,
  );
});
acquisitionStaff.get("/routes", async (req, res) => {
  const offset = Math.max(0, Math.trunc(Number(req.query.offset) || 0));
  res
    .set("Cache-Control", "no-store")
    .json(
      (await pool.query("SELECT * FROM bi_pgi_routes ORDER BY contact_id LIMIT 500 OFFSET $1", [offset])).rows,
    );
});
acquisitionStaff.use((req, res, next) => {
  if (!["admin", "owner"].includes(String((req.user as any).role).toLowerCase())) return res.sendStatus(403);
  next();
});
acquisitionStaff.get("/bf/review", async (_req, res) => {
  const result = await pool.query(`SELECT id,source,kind,reason,occurred_at,payload->'evidence' AS evidence,
 payload->'resolution' AS resolution,account,external_id,reviewed_at FROM bi_pgi_bf_events
 WHERE state='review' ORDER BY received_at LIMIT 100`);
  res.set("Cache-Control", "no-store").json(result.rows);
});
acquisitionStaff.post("/bf/review/:id", async (req, res) => {
  const actor = (req.user as any).staffUserId;
  if (!actor) return res.sendStatus(403);
  const input = z.strictObject({ action: z.enum(["retry", "dismiss"]) }).safeParse(req.body);
  if (!input.success || !z.uuid().safeParse(req.params.id).success) return res.sendStatus(400);
  const state = await reviewBf(pool, req.params.id, actor, input.data.action);
  if (!state) return res.sendStatus(409);
  res.json({ state });
});
acquisitionStaff.post("/preview", async (_req, res) => {
  res.json(await transaction(pool, (db) => evaluate(db, true)));
});
acquisitionStaff.post("/backfill", async (_req, res) => {
  res.json({ activity: await backfillHistory(pool), registered: await syncRegister(pool) });
});
acquisitionStaff.post("/links", async (req, res) => {
  const b = z.strictObject({ contactId: z.uuid(), campaign: z.uuid(), destination: z.url() }).safeParse(req.body);
  if (!b.success) return res.sendStatus(400);
  const { contactId, campaign, destination } = b.data;
  try {
    res.status(201).json(await campaignLink(pool, contactId, campaign, destination));
  } catch (e) {
    if (e instanceof Error && ["unmatched", "invalid_destination"].includes(e.message)) return res.sendStatus(400);
    throw e;
  }
});
acquisitionStaff.post("/links/:digest/revoke", async (req, res) => {
  const row = await pool.query(
    "UPDATE bi_pgi_tokens SET revoked_at=now() WHERE digest=$1 AND revoked_at IS NULL",
    [req.params.digest],
  );
  res.sendStatus(row.rowCount ? 204 : 404);
});
