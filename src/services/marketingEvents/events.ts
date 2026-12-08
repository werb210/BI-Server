// BI_SERVER_MARKETING_EVENTS_v1 (Todd 2026-12-07) - the marketing events pipeline: an event Tony works goes from
// planning (a checklist) to the people met there, to following each one up. People are real bi_contacts linked to
// their firm, so a lender or bank person met at an event registers the firm with PGI (see pgiRegister/register.ts).
export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

export const EVENT_KINDS = ["trade_show", "conference", "lunch", "webinar", "meetup", "other"] as const;
export const EVENT_STATUSES = ["planning", "confirmed", "done", "cancelled"] as const;
export const AUDIENCES = ["lender", "bank", "broker", "other"] as const;

/** The checklist every new event starts with (Tony can add, tick or remove items). */
export const DEFAULT_TASKS: Array<{ title: string; daysBefore: number | null }> = [
  { title: "Register or book the booth", daysBefore: 45 },
  { title: "Order PGI brochures and banner", daysBefore: 21 },
  { title: "Email invited lenders and banks we know there", daysBefore: 10 },
  { title: "Print QR cards with your field-rep link", daysBefore: 7 },
  { title: "Add everyone you met to this event", daysBefore: -1 },
  { title: "Send follow-ups to everyone met", daysBefore: -3 },
];

const txt = (v: unknown, max = 500): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, max) : null;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const dateOrNull = (v: unknown): string | null => (typeof v === "string" && DATE.test(v.trim()) ? v.trim() : null);
const cents = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type EventInput = {
  name?: unknown; kind?: unknown; status?: unknown; starts_on?: unknown; ends_on?: unknown; city?: unknown; region?: unknown;
  country?: unknown; venue?: unknown; website?: unknown; rep_id?: unknown; owner_name?: unknown; budget?: unknown; spent?: unknown;
  linkedin_event_id?: unknown; linkedin_event_url?: unknown;
  goal?: unknown; notes?: unknown;
};

/** The fields a create or edit may set, checked. `problems` names anything wrong in plain words. */
export function cleanEvent(b: EventInput, partial: boolean): { fields: Record<string, unknown>; problems: Record<string, string> } {
  const fields: Record<string, unknown> = {};
  const problems: Record<string, string> = {};
  const has = (k: keyof EventInput) => Object.prototype.hasOwnProperty.call(b, k);
  if (!partial || has("name")) {
    const n = txt(b.name, 200);
    if (!n) problems.name = "Give the event a name.";
    else fields.name = n;
  }
  if (has("kind")) {
    if ((EVENT_KINDS as readonly string[]).includes(String(b.kind))) fields.kind = b.kind;
    else problems.kind = "Pick a kind of event.";
  }
  if (has("status")) {
    if ((EVENT_STATUSES as readonly string[]).includes(String(b.status))) fields.status = b.status;
    else problems.status = "Pick a status.";
  }
  for (const k of ["starts_on", "ends_on"] as const) {
    if (!has(k)) continue;
    if (b[k] === null || b[k] === "") fields[k] = null;
    else if (dateOrNull(b[k])) fields[k] = dateOrNull(b[k]);
    else problems[k] = "Use a date like 2027-03-14.";
  }
  if (fields.starts_on && fields.ends_on && String(fields.ends_on) < String(fields.starts_on)) problems.ends_on = "The end date is before the start date.";
  for (const k of ["city", "region", "country", "venue", "website", "owner_name"] as const) if (has(k)) fields[k] = txt(b[k], 200);
  for (const k of ["goal", "notes"] as const) if (has(k)) fields[k] = txt(b[k], 5000);
  // BI_SERVER_MARKETING_EVENTS_LINKEDIN_v1 - set by the portal after it publishes the event on LinkedIn.
  if (has("linkedin_event_id")) fields.linkedin_event_id = typeof b.linkedin_event_id === "string" && /^\d{1,30}$/.test(b.linkedin_event_id.trim()) ? b.linkedin_event_id.trim() : null;
  if (has("linkedin_event_url")) fields.linkedin_event_url = typeof b.linkedin_event_url === "string" && /^https:\/\/(www\.)?linkedin\.com\//.test(b.linkedin_event_url.trim()) ? b.linkedin_event_url.trim().slice(0, 300) : null;
  if (has("rep_id")) fields.rep_id = typeof b.rep_id === "string" && /^[0-9a-f-]{36}$/i.test(b.rep_id) ? b.rep_id : null;
  if (has("budget")) fields.budget_cents = cents(b.budget);
  if (has("spent")) fields.spent_cents = cents(b.spent);
  return { fields, problems };
}

/** Find the firm by name (operating or legal), or add it as a lender firm. */
export async function companyFor(db: Db, name: string): Promise<string> {
  const found = await db.query(
    `SELECT id::text FROM bi_companies WHERE lower(btrim(coalesce(nullif(operating_name, ''), legal_name))) = lower(btrim($1))
        OR lower(btrim(legal_name)) = lower(btrim($1)) ORDER BY created_at LIMIT 1`,
    [name],
  );
  if (found.rows[0]) return String(found.rows[0].id);
  const ins = await db.query(`INSERT INTO bi_companies (legal_name, kind) VALUES ($1, 'lender') RETURNING id::text`, [name]);
  return String(ins.rows[0].id);
}

export type PersonInput = { full_name?: unknown; email?: unknown; phone?: unknown; title?: unknown; company?: unknown };

/** The person met: an existing contact with the same email, or a new contact linked to their firm. */
export async function contactFor(db: Db, p: PersonInput, audience: string): Promise<{ id: string; created: boolean } | { problem: string }> {
  const name = txt(p.full_name, 200);
  const email = txt(p.email, 320)?.toLowerCase() ?? null;
  const phone = txt(p.phone, 40);
  const company = txt(p.company, 200);
  if (!name && !email) return { problem: "Give at least a name or an email." };
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { problem: "That email does not look right." };
  const companyId = company ? await companyFor(db, company) : null;
  if (email) {
    const ex = await db.query(`SELECT id::text, company_id::text FROM bi_contacts WHERE lower(btrim(email)) = $1 ORDER BY created_at LIMIT 1`, [email]);
    if (ex.rows[0]) {
      await db.query(
        `UPDATE bi_contacts SET company_id = coalesce(company_id, $2::uuid),
                tags = CASE WHEN $3 = ANY(coalesce(tags, '{}')) THEN tags ELSE array_append(coalesce(tags, '{}'), $3) END,
                updated_at = now() WHERE id = $1::uuid`,
        [ex.rows[0].id, companyId, audience],
      );
      return { id: String(ex.rows[0].id), created: false };
    }
  }
  const parts = String(name ?? email).split(/\s+/).filter(Boolean);
  const ins = await db.query(
    `INSERT INTO bi_contacts (full_name, first_name, last_name, email, phone_e164, title, company_id, organization_name, tags, source_first, lifecycle_stage)
     VALUES ($1, $2, $3, $4, $5, $6, $7::uuid, $8, ARRAY[$9, 'event']::text[], 'event', 'lead') RETURNING id::text`,
    [name ?? email, parts[0] ?? null, parts.slice(1).join(" ") || null, email, phone, txt(p.title, 200), companyId, company, audience],
  );
  return { id: String(ins.rows[0].id), created: true };
}

/** Every event with its checklist and follow-up counts, soonest upcoming first, then past events newest first. */
export async function listEvents(db: Db) {
  const r = await db.query(
    `SELECT e.*, e.id::text AS id, e.rep_id::text AS rep_id, fr.full_name AS rep_name,
            (SELECT count(*)::int FROM bi_marketing_event_tasks t WHERE t.event_id = e.id) AS tasks_total,
            (SELECT count(*)::int FROM bi_marketing_event_tasks t WHERE t.event_id = e.id AND t.done_at IS NOT NULL) AS tasks_done,
            (SELECT count(*)::int FROM bi_marketing_event_contacts c WHERE c.event_id = e.id) AS contacts_total,
            (SELECT count(*)::int FROM bi_marketing_event_contacts c WHERE c.event_id = e.id AND c.followed_up_at IS NULL) AS follow_ups_open,
            (SELECT count(*)::int FROM bi_marketing_event_contacts c WHERE c.event_id = e.id AND c.followed_up_at IS NULL
                AND c.follow_up_on IS NOT NULL AND c.follow_up_on <= current_date) AS follow_ups_due
       FROM bi_marketing_events e LEFT JOIN bi_field_reps fr ON fr.id = e.rep_id
      ORDER BY (coalesce(e.ends_on, e.starts_on) >= current_date OR e.starts_on IS NULL) DESC,
               CASE WHEN coalesce(e.ends_on, e.starts_on) >= current_date THEN e.starts_on END ASC NULLS LAST,
               e.starts_on DESC NULLS LAST, e.created_at DESC`,
  );
  return r.rows;
}

/** One event with its checklist and the people met (with whether their firm is on the PGI register). */
export async function eventDetail(db: Db, id: string) {
  const e = await db.query(
    `SELECT e.*, e.id::text AS id, e.rep_id::text AS rep_id, fr.full_name AS rep_name
       FROM bi_marketing_events e LEFT JOIN bi_field_reps fr ON fr.id = e.rep_id WHERE e.id = $1::uuid`,
    [id],
  );
  if (!e.rows[0]) return null;
  const [tasks, people] = await Promise.all([
    db.query(`SELECT id::text, title, due_on, done_at, done_by, position FROM bi_marketing_event_tasks WHERE event_id = $1::uuid ORDER BY position, created_at`, [id]),
    db.query(
      `SELECT m.id::text, m.contact_id::text, m.audience, m.met_at, m.notes, m.follow_up_on, m.followed_up_at, m.followed_up_by, m.follow_up_note,
              c.full_name, c.email, c.phone_e164 AS phone, c.title, c.company_id::text,
              coalesce(nullif(co.operating_name, ''), co.legal_name, c.organization_name) AS company,
              (r.company_id IS NOT NULL AND r.withdrawn_at IS NULL) AS on_register
         FROM bi_marketing_event_contacts m
         JOIN bi_contacts c ON c.id = m.contact_id
         LEFT JOIN bi_companies co ON co.id = c.company_id
         LEFT JOIN bi_pgi_register r ON r.company_id = c.company_id
        WHERE m.event_id = $1::uuid ORDER BY m.met_at DESC`,
      [id],
    ),
  ]);
  return { event: e.rows[0], tasks: tasks.rows, people: people.rows };
}
