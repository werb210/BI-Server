// BI_SERVER_MAYA_VOICE_v1 (Todd 2026-12-29) - what staff Maya needs to act on the Boreal Risk Management
// silo by voice: find a file or person, move a file's stage, log a note. BF-Server owns the preview and the
// staff member's "yes"; these run only after that, behind the Maya service token.
import type { Pool } from "pg";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL_STAGES = new Set(["declined", "policy_issued", "bound", "claim"]);

export type BiFindHit = { kind: "application" | "contact"; id: string; label: string; stage?: string | null; updated_at?: string | null };

function cleanTerm(q: unknown): string {
  return typeof q === "string" ? q.trim().replace(/\s+/g, " ").slice(0, 80) : "";
}

/** Files and contacts whose business, guarantor, contact name, email or public id matches. Newest first, 10 at most. */
export async function findBi(pool: Pool, query: unknown): Promise<{ ok: boolean; error?: string; hits: BiFindHit[] }> {
  const term = cleanTerm(query);
  if (term.length < 2) return { ok: false, error: "query_required", hits: [] };
  const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const apps = await pool.query<{ id: string; label: string | null; stage: string | null; updated_at: string | null }>(
    `SELECT a.id::text AS id,
            COALESCE(NULLIF(a.business_name, ''), co.legal_name, NULLIF(a.guarantor_name, ''),
                     NULLIF(TRIM(CONCAT_WS(' ', a.first_name, a.last_name)), ''), c.full_name, a.public_id) AS label,
            a.stage::text AS stage, a.updated_at::text AS updated_at
       FROM bi_applications a
       LEFT JOIN bi_companies co ON co.id = a.company_id
       LEFT JOIN bi_contacts c ON c.id = a.primary_contact_id
      WHERE COALESCE(a.is_demo, false) = false
        AND (a.business_name ILIKE $1 OR co.legal_name ILIKE $1 OR co.operating_name ILIKE $1
             OR a.guarantor_name ILIKE $1 OR CONCAT_WS(' ', a.first_name, a.last_name) ILIKE $1
             OR c.full_name ILIKE $1 OR a.public_id ILIKE $1)
      ORDER BY a.updated_at DESC
      LIMIT 6`,
    [like],
  );
  const contacts = await pool.query<{ id: string; label: string }>(
    `SELECT c.id::text AS id, c.full_name AS label
       FROM bi_contacts c
      WHERE c.full_name ILIKE $1 OR c.email ILIKE $1
      ORDER BY c.created_at DESC
      LIMIT 4`,
    [like],
  );
  return {
    ok: true,
    hits: [
      ...apps.rows.map((r) => ({ kind: "application" as const, id: r.id, label: r.label ?? "Application", stage: r.stage, updated_at: r.updated_at })),
      ...contacts.rows.map((r) => ({ kind: "contact" as const, id: r.id, label: r.label })),
    ],
  };
}

export async function biStages(pool: Pool): Promise<string[]> {
  const r = await pool.query<{ v: string }>(`SELECT unnest(enum_range(NULL::bi_pipeline_stage))::text AS v`);
  return r.rows.map((x) => x.v);
}

/** Current stage and a label, for BF-Server's preview. */
export async function describeBiApplication(pool: Pool, id: unknown): Promise<{ id: string; label: string; stage: string } | null> {
  const appId = typeof id === "string" ? id.trim() : "";
  if (!UUID.test(appId)) return null;
  const r = await pool.query<{ id: string; label: string | null; stage: string }>(
    `SELECT a.id::text AS id, COALESCE(NULLIF(a.business_name, ''), co.legal_name, NULLIF(a.guarantor_name, ''), a.public_id) AS label,
            a.stage::text AS stage
       FROM bi_applications a LEFT JOIN bi_companies co ON co.id = a.company_id
      WHERE a.id = $1::uuid`,
    [appId],
  );
  const row = r.rows[0];
  return row ? { id: row.id, label: row.label ?? "Application", stage: row.stage } : null;
}

/** Same effect as the portal's stage drag: stage, purge queue for a closed file, and a timeline row. */
export async function moveBiStage(
  pool: Pool,
  input: { applicationId: unknown; stage: unknown; staffName?: unknown },
): Promise<{ ok: boolean; error?: string; from?: string; to?: string; label?: string }> {
  const app = await describeBiApplication(pool, input.applicationId);
  if (!app) return { ok: false, error: "application_not_found" };
  const stage = typeof input.stage === "string" ? input.stage.trim().toLowerCase() : "";
  if (!(await biStages(pool)).includes(stage)) return { ok: false, error: "invalid_stage" };
  if (stage === app.stage) return { ok: true, from: app.stage, to: stage, label: app.label };
  await pool.query(`UPDATE bi_applications SET stage = $2::bi_pipeline_stage, updated_at = NOW() WHERE id = $1::uuid`, [app.id, stage]);
  if (TERMINAL_STAGES.has(stage)) {
    await pool.query(
      `INSERT INTO bi_purge_queue(application_id, eligible_at) VALUES($1, NOW()) ON CONFLICT (application_id) DO NOTHING`,
      [app.id],
    );
  }
  const who = typeof input.staffName === "string" && input.staffName.trim() ? ` by ${input.staffName.trim().slice(0, 80)} via Maya` : " via Maya";
  await pool.query(
    `INSERT INTO bi_activity(application_id, actor_type, actor_user_id, event_type, summary, meta)
     VALUES($1, 'staff', NULL, 'stage_change', $2, $3::jsonb)`,
    [app.id, `Stage changed to ${stage}${who}`, JSON.stringify({ stage, from: app.stage, source: "maya_voice" })],
  );
  return { ok: true, from: app.stage, to: stage, label: app.label };
}

export async function addBiNote(pool: Pool, input: { applicationId: unknown; body: unknown }): Promise<{ ok: boolean; error?: string; id?: string }> {
  const app = await describeBiApplication(pool, input.applicationId);
  if (!app) return { ok: false, error: "application_not_found" };
  const body = typeof input.body === "string" ? input.body.trim().slice(0, 4000) : "";
  if (!body) return { ok: false, error: "body_required" };
  const r = await pool.query<{ id: string }>(
    `INSERT INTO bi_notes (application_id, body) VALUES ($1::uuid, $2) RETURNING id::text AS id`,
    [app.id, body],
  );
  return { ok: true, id: r.rows[0]?.id };
}
