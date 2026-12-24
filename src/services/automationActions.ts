// BI_SERVER_AUTOMATION_EVENTS_v1 - the PGI steps of a BI-silo workflow. BF-Server's workflow engine calls
// POST /api/v1/bi/internal/automation/action; the records, opt-outs and sequences all live here.
// Emails to applicants are transactional (their own application); emails to lenders and other contacts are
// marketing and carry the Boreal Risk Management unsubscribe. Both skip anyone on the suppression list.
import { enroll as enrollLinkedIn } from "./linkedin/sequences";
import { scheduleFromNow } from "./sequenceSchedule";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type Subject = { type: "application" | "contact"; id: string };
export type ActionDeps = {
  email: (input: { to: string; subject: string; text: string; html: string; transactional: boolean }) => Promise<unknown>;
  sms: (to: string, body: string) => Promise<{ ok: boolean; error?: string }>;
};

/** The portal's 10 stages, and the legacy stage-enum value each one also sets (so the Kanban follows). */
export const APP_STAGES: Record<string, string | null> = {
  created: "new_application", in_progress: null, document_review: "documents_pending", ready_for_submission: null, submitted: "submitted",
  under_review: "under_review", information_required: null, approved: "approved", declined: "declined", policy_issued: "policy_issued",
};
export const CONTACT_STAGES = ["new", "queued", "contacted", "engaged", "meeting_booked", "qualified", "nurture", "disqualified"];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ActionError extends Error { constructor(public status: number, message: string) { super(message); } }

/** The contact a step works on: the contact itself, or the application's primary contact. */
async function contactOf(db: Db, s: Subject): Promise<string | null> {
  if (s.type === "contact") return s.id;
  const r = await db.query(`SELECT primary_contact_id::text AS id FROM bi_applications WHERE id = $1::uuid`, [s.id]);
  return r.rows[0]?.id ?? null;
}

async function reach(db: Db, s: Subject): Promise<{ email: string | null; phone: string | null; transactional: boolean }> {
  if (s.type === "application") {
    const r = await db.query(
      `SELECT coalesce(a.guarantor_email, a.data->>'email', c.email) AS email, coalesce(a.guarantor_phone, a.applicant_phone_e164, c.phone_e164) AS phone
         FROM bi_applications a LEFT JOIN bi_contacts c ON c.id = a.primary_contact_id WHERE a.id = $1::uuid`, [s.id]);
    return { email: r.rows[0]?.email ?? null, phone: r.rows[0]?.phone ?? null, transactional: true };
  }
  const r = await db.query(`SELECT email, phone_e164 AS phone FROM bi_contacts WHERE id = $1::uuid AND coalesce(outreach_excluded, false) = false`, [s.id]);
  return { email: r.rows[0]?.email ?? null, phone: r.rows[0]?.phone ?? null, transactional: false };
}

export async function automationOptions(db: Db): Promise<{ emailSequences: string[]; linkedinSequences: string[] }> {
  const e = await db.query(`SELECT name FROM bi_sequences WHERE deleted_at IS NULL AND status IN ('active', 'paused', 'draft') ORDER BY name LIMIT 200`);
  const l = await db.query(`SELECT name FROM bi_li_sequences WHERE status <> 'archived' ORDER BY name LIMIT 200`).catch(() => ({ rows: [] as any[] }));
  return { emailSequences: e.rows.map((r) => String(r.name)), linkedinSequences: l.rows.map((r: any) => String(r.name)) };
}

export async function runAutomationAction(db: Db, deps: ActionDeps, action: string, subject: Subject, params: Record<string, unknown>, meta: { workflowId?: string | null } = {}): Promise<string> {
  if (!subject || !["application", "contact"].includes(subject.type) || !UUID.test(String(subject.id))) throw new ActionError(400, "bad_subject");
  switch (action) {
    case "bi_set_stage": {
      if (subject.type !== "application") return "skip: not an application";
      const stage = str(params.stage, 60);
      if (!(stage in APP_STAGES)) throw new ActionError(400, "unknown_stage");
      const legacy = APP_STAGES[stage];
      const r = await db.query(
        `UPDATE bi_applications SET status = $2, stage = coalesce($3::bi_pipeline_stage, stage), updated_at = now() WHERE id = $1::uuid AND coalesce(status, '') <> $2`,
        [subject.id, stage, legacy]);
      if (!r.rowCount) return `already at ${stage}`;
      await db.query(`INSERT INTO bi_activity (application_id, actor_type, event_type, summary, meta) VALUES ($1::uuid, 'system', 'stage_change', $2, $3::jsonb)`,
        [subject.id, `Stage changed to ${stage} by a workflow`, JSON.stringify({ stage, workflowId: meta.workflowId ?? null })]);
      return `stage ${stage}`;
    }
    case "bi_set_contact_stage": {
      const stage = str(params.stage, 60);
      if (!CONTACT_STAGES.includes(stage)) throw new ActionError(400, "unknown_stage");
      const id = await contactOf(db, subject);
      if (!id) return "skip: no contact";
      await db.query(`UPDATE bi_contacts SET outreach_stage = $2, outreach_updated_at = now() WHERE id = $1::uuid`, [id, stage]);
      return `contact stage ${stage}`;
    }
    case "bi_add_note": {
      const body = str(params.body, 4000);
      if (!body) throw new ActionError(400, "note_required");
      if (subject.type === "application") {
        await db.query(`INSERT INTO bi_activity (application_id, actor_type, event_type, summary, meta) VALUES ($1::uuid, 'system', 'note', $2, $3::jsonb)`,
          [subject.id, body, JSON.stringify({ source: "workflow", workflowId: meta.workflowId ?? null })]);
        return "note added to the application";
      }
      await db.query(`INSERT INTO bi_contact_activity (contact_id, actor_name, event_type, body, meta) VALUES ($1::uuid, 'Workflow', 'note', $2, $3::jsonb)`,
        [subject.id, body, JSON.stringify({ source: "workflow", workflowId: meta.workflowId ?? null })]);
      return "note added to the contact";
    }
    case "bi_send_email": {
      const subjectLine = str(params.subject, 300);
      const body = str(params.body, 10_000);
      if (!subjectLine || !body) throw new ActionError(400, "subject_and_body_required");
      const who = await reach(db, subject);
      if (!who.email || !who.email.includes("@")) return "skip: no email";
      const sup = await db.query(`SELECT 1 FROM bi_suppressions WHERE lower(identifier) = lower($1) AND channel IN ('email', 'all') LIMIT 1`, [who.email]);
      if (sup.rows.length) return "skip: unsubscribed";
      await deps.email({ to: who.email, subject: subjectLine, text: body, html: esc(body).replace(/\n/g, "<br>"), transactional: who.transactional });
      return `email sent: ${subjectLine}`;
    }
    case "bi_send_sms": {
      const body = str(params.body, 1200);
      if (!body) throw new ActionError(400, "body_required");
      const who = await reach(db, subject);
      if (!who.phone) return "skip: no phone";
      const out = await db.query(`SELECT 1 FROM bi_sms_opt_outs WHERE phone_e164 = $1 LIMIT 1`, [who.phone]);
      if (out.rows.length) return "skip: opted out of texts";
      const r = await deps.sms(who.phone, body);
      if (!r.ok) throw new ActionError(502, `text failed: ${String(r.error ?? "").slice(0, 160)}`);
      return "text sent";
    }
    case "bi_assign_owner": {
      const userId = str(params.userId, 60);
      if (!UUID.test(userId)) throw new ActionError(400, "bad_user");
      const id = await contactOf(db, subject);
      if (!id) return "skip: no contact";
      await db.query(`UPDATE bi_contacts SET owner_user_id = $2::uuid, updated_at = now() WHERE id = $1::uuid`, [id, userId]);
      return `owner ${userId}`;
    }
    case "bi_add_to_email_sequence": {
      const id = await contactOf(db, subject);
      if (!id) return "skip: no contact";
      const seq = (await db.query(`SELECT * FROM bi_sequences WHERE lower(name) = lower($1) AND deleted_at IS NULL ORDER BY (status = 'active') DESC LIMIT 1`, [str(params.sequence, 200)])).rows[0];
      if (!seq) throw new ActionError(404, "sequence_not_found");
      const first = await db.query(`SELECT delay_seconds FROM bi_sequence_steps WHERE sequence_id = $1 ORDER BY position ASC LIMIT 1`, [seq.id]);
      const dueAt = scheduleFromNow(Number(first.rows[0]?.delay_seconds ?? 0), {
        startHour: Number(seq.send_hours_local_start ?? 9), endHour: Number(seq.send_hours_local_end ?? 21), weekdaysOnly: seq.send_weekdays_only !== false,
      });
      // Same checks as adding someone by hand: an email, marketing consent, not unsubscribed.
      const r = await db.query(
        `INSERT INTO bi_sequence_enrollments (sequence_id, contact_id, status, current_step, next_step_at)
         SELECT $1, c.id, 'active', 0, $3 FROM bi_contacts c
          WHERE c.id = $2::uuid AND c.email IS NOT NULL AND position('@' in c.email) > 1 AND c.marketing_consent_basis IS NOT NULL
            AND (c.marketing_consent_expires_at IS NULL OR c.marketing_consent_expires_at > now())
            AND NOT EXISTS (SELECT 1 FROM bi_suppressions s WHERE lower(s.identifier) = lower(c.email) AND s.channel IN ('email', 'all'))
         ON CONFLICT (sequence_id, contact_id) DO UPDATE SET status = 'active', current_step = 0, next_step_at = EXCLUDED.next_step_at, started_at = now(),
               last_step_at = NULL, completed_at = NULL, paused_reason = NULL
          WHERE bi_sequence_enrollments.status IN ('completed', 'stopped')`, [seq.id, id, dueAt]);
      return r.rowCount ? `added to ${seq.name}` : "skip: no email, no marketing consent, unsubscribed or already in it";
    }
    case "bi_add_to_linkedin_sequence": {
      const id = await contactOf(db, subject);
      if (!id) return "skip: no contact";
      const seq = (await db.query(`SELECT id::text FROM bi_li_sequences WHERE lower(name) = lower($1) AND status <> 'archived' LIMIT 1`, [str(params.sequence, 200)])).rows[0];
      if (!seq) throw new ActionError(404, "sequence_not_found");
      const n = await enrollLinkedIn(db as any, seq.id, { contactIds: [id], source: "workflow" });
      return n ? "added to the LinkedIn sequence" : "skip: has an email (email flow first), no LinkedIn name, or already in a sequence";
    }
    case "bi_stop_sequences": {
      const id = await contactOf(db, subject);
      if (!id) return "skip: no contact";
      const a = await db.query(`UPDATE bi_sequence_enrollments SET status = 'stopped', paused_reason = 'workflow', next_step_at = NULL WHERE contact_id = $1::uuid AND status IN ('active', 'paused')`, [id]);
      const b = await db.query(`UPDATE bi_li_enrollments SET status = 'stopped', updated_at = now() WHERE contact_id = $1::uuid AND status = 'active'`, [id]);
      return `stopped ${(a.rowCount ?? 0) + (b.rowCount ?? 0)} sequence(s)`;
    }
    default:
      throw new ActionError(400, "unknown_action");
  }
}

export const defaultActionDeps: ActionDeps = {
  async email(input) {
    const { sendBiMarketingEmail } = await import("./biSendgridService");
    return sendBiMarketingEmail({ to: input.to, subject: input.subject, text: input.text, html: input.html, transactional: input.transactional });
  },
  async sms(to, body) {
    const token = String(process.env.BACKEND_SERVICE_TOKEN ?? "").trim();
    if (!token) return { ok: false, error: "BACKEND_SERVICE_TOKEN is not set" };
    const base = (process.env.BF_SERVER_URL || "https://server.boreal.financial").replace(/\/+$/, "");
    const r = await fetch(`${base}/api/service/sms`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Silo": "BI", "X-Backend-Token": token },
      body: JSON.stringify({ to, body }), signal: AbortSignal.timeout(20_000),
    });
    return r.ok ? { ok: true } : { ok: false, error: `BF-Server ${r.status}` };
  },
};
