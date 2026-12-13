// BI_SERVER_LI_CONNECTIONS_v1 (Todd 2026-12-13: "I have 3400 that would love to hear about this") - imports a LinkedIn
// connections export (Settings > Data privacy > Get a copy of your data > Connections) into the Insurance CRM, tagged
// linkedin_connection, and remembers whose connection each person is, so a "my connections" sequence gives them only
// to that person. Matching: the profile link, else the email, else exactly one contact with that name.
import { LENDERISH } from "./capture";
import { normalizeLinkedInUrl } from "./connectQueue";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type ConnectionRow = { first_name?: unknown; last_name?: unknown; url?: unknown; email?: unknown; company?: unknown; position?: unknown; connected_on?: unknown };
const clean = (v: unknown, n = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** "12 Dec 2026" / "2026-12-12" -> "2026-12-12". */
export function connectedDate(v: unknown): string | null {
  const s = clean(v, 40);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}

export async function importConnections(db: Db, rows: ConnectionRow[], me: { id: string | null }) {
  if (!me.id) throw Object.assign(new Error("Sign in again, then import."), { status: 400 });
  const out = { read: 0, added: 0, updated: 0, skipped: 0, companies_added: 0, contact_ids: [] as string[] };
  const companies = new Map<string, string>();
  for (const r of rows.slice(0, 1000)) {
    const first = clean(r.first_name, 80), last = clean(r.last_name, 80);
    const name = [first, last].filter(Boolean).join(" ");
    const url = normalizeLinkedInUrl(clean(r.url, 400));
    const email = clean(r.email, 200).toLowerCase() || null;
    const company = clean(r.company, 160) || null, title = clean(r.position, 160) || null;
    if (!name || (!url && !email)) { out.skipped++; continue; }
    out.read++;
    let companyId: string | null = null;
    if (company) {
      const key = company.toLowerCase();
      companyId = companies.get(key) ?? null;
      if (!companyId) {
        const found = (await db.query(`SELECT id::text AS id FROM bi_companies WHERE lower(btrim(coalesce(operating_name, ''))) = $1 OR lower(btrim(legal_name)) = $1 ORDER BY (kind = 'lender') DESC, created_at LIMIT 1`, [key])).rows[0];
        if (found) companyId = found.id;
        else {
          const lender = LENDERISH.test(company);
          companyId = (await db.query(`INSERT INTO bi_companies (legal_name, kind, tags) VALUES ($1, $2, $3::text[]) RETURNING id::text AS id`, [company, lender ? "lender" : "applicant", lender ? ["lender"] : []])).rows[0].id;
          out.companies_added++;
        }
        companies.set(key, companyId!);
      }
    }
    let c = url ? (await db.query(`SELECT id::text AS id FROM bi_contacts WHERE lower(rtrim(linkedin_url, '/')) = lower(rtrim($1, '/')) ORDER BY updated_at DESC LIMIT 1`, [url])).rows[0] : undefined;
    if (!c && email) c = (await db.query(`SELECT id::text AS id FROM bi_contacts WHERE lower(email) = $1 ORDER BY updated_at DESC LIMIT 1`, [email])).rows[0];
    if (!c) { const byName = (await db.query(`SELECT id::text AS id FROM bi_contacts WHERE lower(btrim(full_name)) = lower($1) LIMIT 2`, [name])).rows; if (byName.length === 1) c = byName[0]; }
    if (c) {
      await db.query(
        `UPDATE bi_contacts SET linkedin_url = coalesce(linkedin_url, $2), email = coalesce(email, $3), title = coalesce($4, title),
                company_id = coalesce(company_id, $5::uuid), organization_name = coalesce(organization_name, $6),
                tags = ARRAY(SELECT DISTINCT unnest(coalesce(tags, '{}'::text[]) || ARRAY['linkedin_connection']::text[])),
                linkedin_status = coalesce(linkedin_status, 'connected'), linkedin_status_at = coalesce(linkedin_status_at, now()), updated_at = now()
          WHERE id = $1::uuid`, [c.id, url, email, title, companyId, company]);
      out.updated++;
    } else {
      const lender = LENDERISH.test(company ?? "");
      c = (await db.query(
        `INSERT INTO bi_contacts (full_name, first_name, last_name, email, title, company_id, organization_name, linkedin_url, tags, source_first, outreach_segment, linkedin_status, linkedin_status_at)
         VALUES ($1, $2, $3, $4, $5, $6::uuid, $7, $8, $9::text[], 'linkedin_connections', $10, 'connected', now()) RETURNING id::text AS id`,
        [name, first || null, last || null, email, title, companyId, company, url, lender ? ["linkedin_connection", "lender"] : ["linkedin_connection"], lender ? "lender" : null])).rows[0];
      out.added++;
    }
    await db.query(`INSERT INTO bi_li_connections (user_id, contact_id, connected_on) VALUES ($1, $2::uuid, $3) ON CONFLICT (user_id, contact_id) DO NOTHING`, [me.id, c!.id, connectedDate(r.connected_on)]);
    out.contact_ids.push(c!.id);
  }
  return out;
}

export async function connectionCount(db: Db, me: { id: string | null }) {
  return Number((await db.query(`SELECT count(*)::int AS n FROM bi_li_connections WHERE user_id = $1`, [me.id])).rows[0]?.n ?? 0);
}
