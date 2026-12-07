// BI_SERVER_MARKETING_EVENTS_v1 (Todd 2026-12-07) - the marketing events pipeline (mounted at /api/v1/bi behind requireAuth):
//   GET    /marketing-events                         every event with checklist and follow-up counts
//   POST   /marketing-events                         { name, kind?, status?, starts_on?, ends_on?, city?, ... } (starts with a checklist)
//   GET    /marketing-events/:id                     the event, its checklist and the people met
//   PATCH  /marketing-events/:id                     edit any field
//   DELETE /marketing-events/:id                     remove (Admin)
//   POST   /marketing-events/:id/tasks               { title, due_on? }
//   PATCH  /marketing-events/:id/tasks/:taskId       { done?, title?, due_on? }
//   DELETE /marketing-events/:id/tasks/:taskId
//   POST   /marketing-events/:id/people              { full_name?, email?, phone?, title?, company?, audience?, notes?, follow_up_on? } or { contact_id, ... }
//   PATCH  /marketing-events/:id/people/:personId    { followed_up?, follow_up_note?, follow_up_on?, notes?, audience? }
//   DELETE /marketing-events/:id/people/:personId
import express, { type Request, type Response } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { syncRegister } from "../services/pgiRegister/register";
import {
  AUDIENCES, DEFAULT_TASKS, addDays, cleanEvent, contactFor, dateOrNull, eventDetail, listEvents, type Db,
} from "../services/marketingEvents/events";

const db = () => pool as unknown as Db;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const who = (req: Request) => String((req as any).user?.name ?? (req as any).user?.email ?? "").slice(0, 120) || null;
const isAdmin = (req: Request) => ["admin", "owner"].includes(String((req as any).user?.role ?? "").toLowerCase());
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => {
  fn(req, res).catch((err) => {
    logger.error({ err: (err as Error)?.message, path: req.path }, "bi.marketing_events.failed");
    if (!res.headersSent) res.status(500).json({ ok: false, error: "internal_error" });
  });
};
const notFound = { ok: false, error: "not_found", message: "That event was not found." };
const audienceOf = (v: unknown) => ((AUDIENCES as readonly string[]).includes(String(v)) ? String(v) : "lender");

async function exists(id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const r = await db().query(`SELECT 1 FROM bi_marketing_events WHERE id = $1::uuid`, [id]);
  return r.rows.length > 0;
}

export const marketingEventsRouter = express.Router();

marketingEventsRouter.get("/marketing-events", wrap(async (_req, res) => {
  res.json({ ok: true, events: await listEvents(db()) });
}));

marketingEventsRouter.post("/marketing-events", wrap(async (req, res) => {
  const { fields, problems } = cleanEvent(req.body ?? {}, false);
  if (Object.keys(problems).length) return res.status(400).json({ ok: false, errors: problems });
  fields.created_by = who(req);
  const cols = Object.keys(fields);
  const r = await db().query(
    `INSERT INTO bi_marketing_events (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id::text`,
    cols.map((c) => fields[c]),
  );
  const id = String(r.rows[0].id);
  if (req.body?.checklist !== false) {
    const start = typeof fields.starts_on === "string" ? fields.starts_on : null;
    const end = typeof fields.ends_on === "string" ? fields.ends_on : start;
    let pos = 0;
    for (const t of DEFAULT_TASKS) {
      const due = t.daysBefore === null ? null : t.daysBefore >= 0 ? (start ? addDays(start, -t.daysBefore) : null) : (end ? addDays(end, -t.daysBefore) : null);
      await db().query(`INSERT INTO bi_marketing_event_tasks (event_id, title, due_on, position) VALUES ($1::uuid, $2, $3::date, $4)`, [id, t.title, due, pos++]);
    }
  }
  res.status(201).json({ ok: true, ...(await eventDetail(db(), id)) });
}));

marketingEventsRouter.get("/marketing-events/:id", wrap(async (req, res) => {
  if (!UUID.test(String(req.params.id))) return res.status(404).json(notFound);
  const d = await eventDetail(db(), String(req.params.id));
  if (!d) return res.status(404).json(notFound);
  res.json({ ok: true, ...d });
}));

marketingEventsRouter.patch("/marketing-events/:id", wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!(await exists(id))) return res.status(404).json(notFound);
  const { fields, problems } = cleanEvent(req.body ?? {}, true);
  if (Object.keys(problems).length) return res.status(400).json({ ok: false, errors: problems });
  const cols = Object.keys(fields);
  if (cols.length) {
    await db().query(
      `UPDATE bi_marketing_events SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1::uuid`,
      [id, ...cols.map((c) => fields[c])],
    );
  }
  res.json({ ok: true, ...(await eventDetail(db(), id)) });
}));

marketingEventsRouter.delete("/marketing-events/:id", wrap(async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ ok: false, error: "admin_only", message: "Only an Admin can remove an event." });
  const id = String(req.params.id);
  if (!(await exists(id))) return res.status(404).json(notFound);
  await db().query(`DELETE FROM bi_marketing_events WHERE id = $1::uuid`, [id]);
  res.json({ ok: true });
}));

marketingEventsRouter.post("/marketing-events/:id/tasks", wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!(await exists(id))) return res.status(404).json(notFound);
  const title = String(req.body?.title ?? "").trim().slice(0, 300);
  if (!title) return res.status(400).json({ ok: false, errors: { title: "Write the task first." } });
  await db().query(
    `INSERT INTO bi_marketing_event_tasks (event_id, title, due_on, position)
     VALUES ($1::uuid, $2, $3::date, (SELECT coalesce(max(position), -1) + 1 FROM bi_marketing_event_tasks WHERE event_id = $1::uuid))`,
    [id, title, dateOrNull(req.body?.due_on)],
  );
  res.status(201).json({ ok: true, ...(await eventDetail(db(), id)) });
}));

marketingEventsRouter.patch("/marketing-events/:id/tasks/:taskId", wrap(async (req, res) => {
  const id = String(req.params.id);
  const taskId = String(req.params.taskId);
  if (!(await exists(id)) || !UUID.test(taskId)) return res.status(404).json(notFound);
  const b = req.body ?? {};
  const sets: string[] = [];
  const vals: unknown[] = [id, taskId];
  if (typeof b.done === "boolean") {
    vals.push(b.done ? who(req) : null);
    sets.push(b.done ? `done_at = coalesce(done_at, now()), done_by = $${vals.length}` : `done_at = NULL, done_by = $${vals.length}`);
  }
  if (typeof b.title === "string" && b.title.trim()) { vals.push(b.title.trim().slice(0, 300)); sets.push(`title = $${vals.length}`); }
  if ("due_on" in b) { vals.push(dateOrNull(b.due_on)); sets.push(`due_on = $${vals.length}::date`); }
  if (sets.length) await db().query(`UPDATE bi_marketing_event_tasks SET ${sets.join(", ")} WHERE event_id = $1::uuid AND id = $2::uuid`, vals);
  res.json({ ok: true, ...(await eventDetail(db(), id)) });
}));

marketingEventsRouter.delete("/marketing-events/:id/tasks/:taskId", wrap(async (req, res) => {
  const id = String(req.params.id);
  const taskId = String(req.params.taskId);
  if (!(await exists(id)) || !UUID.test(taskId)) return res.status(404).json(notFound);
  await db().query(`DELETE FROM bi_marketing_event_tasks WHERE event_id = $1::uuid AND id = $2::uuid`, [id, taskId]);
  res.json({ ok: true, ...(await eventDetail(db(), id)) });
}));

marketingEventsRouter.post("/marketing-events/:id/people", wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!(await exists(id))) return res.status(404).json(notFound);
  const b = req.body ?? {};
  const audience = audienceOf(b.audience);
  let contactId: string;
  let created = false;
  if (typeof b.contact_id === "string" && UUID.test(b.contact_id)) {
    const c = await db().query(`SELECT id::text FROM bi_contacts WHERE id = $1::uuid`, [b.contact_id]);
    if (!c.rows[0]) return res.status(404).json({ ok: false, error: "contact_not_found", message: "That contact was not found." });
    contactId = String(c.rows[0].id);
  } else {
    const r = await contactFor(db(), b, audience);
    if ("problem" in r) return res.status(400).json({ ok: false, errors: { person: r.problem } });
    contactId = r.id;
    created = r.created;
  }
  // Follow up two business-ish days after the event by default.
  const ev = await db().query(`SELECT coalesce(ends_on, starts_on, current_date)::text AS d FROM bi_marketing_events WHERE id = $1::uuid`, [id]);
  const followUp = dateOrNull(b.follow_up_on) ?? addDays(String(ev.rows[0].d).slice(0, 10), 2);
  await db().query(
    `INSERT INTO bi_marketing_event_contacts (event_id, contact_id, audience, notes, follow_up_on, added_by)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::date, $6)
     ON CONFLICT (event_id, contact_id) DO UPDATE SET audience = EXCLUDED.audience, notes = coalesce(EXCLUDED.notes, bi_marketing_event_contacts.notes)`,
    [id, contactId, audience, typeof b.notes === "string" ? b.notes.trim().slice(0, 5000) || null : null, followUp, who(req)],
  );
  const registered = await syncRegister(db());
  res.status(201).json({ ok: true, contact_id: contactId, contact_created: created, registered, ...(await eventDetail(db(), id)) });
}));

marketingEventsRouter.patch("/marketing-events/:id/people/:personId", wrap(async (req, res) => {
  const id = String(req.params.id);
  const pid = String(req.params.personId);
  if (!(await exists(id)) || !UUID.test(pid)) return res.status(404).json(notFound);
  const b = req.body ?? {};
  const sets: string[] = [];
  const vals: unknown[] = [id, pid];
  if (typeof b.followed_up === "boolean") {
    vals.push(b.followed_up ? who(req) : null);
    sets.push(b.followed_up ? `followed_up_at = coalesce(followed_up_at, now()), followed_up_by = $${vals.length}` : `followed_up_at = NULL, followed_up_by = $${vals.length}`);
  }
  if ("follow_up_note" in b) { vals.push(typeof b.follow_up_note === "string" ? b.follow_up_note.trim().slice(0, 5000) || null : null); sets.push(`follow_up_note = $${vals.length}`); }
  if ("notes" in b) { vals.push(typeof b.notes === "string" ? b.notes.trim().slice(0, 5000) || null : null); sets.push(`notes = $${vals.length}`); }
  if ("follow_up_on" in b) { vals.push(dateOrNull(b.follow_up_on)); sets.push(`follow_up_on = $${vals.length}::date`); }
  if ("audience" in b) { vals.push(audienceOf(b.audience)); sets.push(`audience = $${vals.length}`); }
  if (sets.length) await db().query(`UPDATE bi_marketing_event_contacts SET ${sets.join(", ")} WHERE event_id = $1::uuid AND id = $2::uuid`, vals);
  if ("audience" in b) await syncRegister(db());
  res.json({ ok: true, ...(await eventDetail(db(), id)) });
}));

marketingEventsRouter.delete("/marketing-events/:id/people/:personId", wrap(async (req, res) => {
  const id = String(req.params.id);
  const pid = String(req.params.personId);
  if (!(await exists(id)) || !UUID.test(pid)) return res.status(404).json(notFound);
  await db().query(`DELETE FROM bi_marketing_event_contacts WHERE event_id = $1::uuid AND id = $2::uuid`, [id, pid]);
  res.json({ ok: true, ...(await eventDetail(db(), id)) });
}));
