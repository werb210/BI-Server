// BI_SERVER_LINKEDIN_CAPTURE_v1 (Todd 2026-12-10) - "Save to Boreal CRM": Todd opens a LinkedIn profile himself and
// clicks a bookmark that reads the page he is looking at (name, headline, current job, location, profile link) and
// hands it to the portal. This saves it: finds the contact (profile link, else name), or adds them; finds or adds
// their current company; notes a job move; and puts a lender or bank they moved to on the PGI register.
import { normalizeLinkedInUrl } from "./connectQueue";

export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type Capture = { url?: unknown; name?: unknown; headline?: unknown; title?: unknown; company?: unknown; location?: unknown; sales_url?: unknown };

const clean = (v: unknown, max = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
export const LENDERISH = /\b(bank|bancorp|credit union|lending|lender|loan|cdfi|capital|financial|finance|funding|mortgage|community futures|savings|trust)\b/i;

/** "Ashland, Kentucky, United States" -> city, state, country. */
export function splitLocation(loc: string): { city: string | null; state: string | null; country: string | null } {
  const p = loc.split(",").map((x) => x.trim()).filter(Boolean);
  if (p.length >= 3) return { city: p[0]!, state: p[1]!, country: p[p.length - 1]! };
  if (p.length === 2) return { city: null, state: p[0]!, country: p[1]! };
  return { city: null, state: null, country: null };
}

/** The job title from a headline like "SBA Lending Officer | AVP | Helping..." when the page gave none. */
export function titleFromHeadline(headline: string): string | null {
  const first = headline.split(/\s[|·•]\s|\s+at\s+/i)[0]?.trim() ?? "";
  return first && first.length <= 100 ? first : null;
}

export async function saveCapture(db: Db, input: Capture, who: { id: string | null; name: string | null }) {
  const url = normalizeLinkedInUrl(clean(input.url, 500));
  // BI_SERVER_SALESNAV_CAPTURE_v1 - a person from a Sales Navigator results page has a Sales Navigator link, not a
  // linkedin.com/in/ one: they are matched by name (and company) and saved without a profile link.
  const salesUrl = /linkedin\.com\/sales\/(lead|people)\//i.test(clean(input.sales_url, 600)) ? clean(input.sales_url, 600).split("?")[0]! : null;
  if (!url && !salesUrl) throw Object.assign(new Error("Open a LinkedIn profile (linkedin.com/in/...) first, then click the bookmark."), { status: 400 });
  const name = clean(input.name, 160).replace(/,\s*[A-Z]{2,6}(,\s*[A-Z]{2,6})*$/, ""); // "Samantha McDavid, CUCO" -> "Samantha McDavid"
  if (!name) throw Object.assign(new Error("The bookmark could not read a name from that page."), { status: 400 });
  const headline = clean(input.headline, 300);
  const company = clean(input.company, 160) || null;
  const title = clean(input.title, 160) || titleFromHeadline(headline);
  const loc = splitLocation(clean(input.location, 160));
  const [first, ...rest] = name.split(" ");

  // 1. The contact: the saved profile link first, else exactly one contact with that name.
  let contact = url ? (await db.query(
    `SELECT id::text AS id, full_name, company_id::text AS company_id, organization_name, title, tags, outreach_segment
       FROM bi_contacts WHERE lower(rtrim(linkedin_url, '/')) = lower(rtrim($1, '/')) ORDER BY updated_at DESC LIMIT 1`, [url])).rows[0] : undefined;
  if (!contact) {
    const byName = (await db.query(
      `SELECT id::text AS id, full_name, company_id::text AS company_id, organization_name, title, tags, outreach_segment
         FROM bi_contacts WHERE lower(btrim(full_name)) = lower($1) LIMIT 2`, [name])).rows;
    if (byName.length === 1) contact = byName[0];
    // Two people with the same name: the one at the same company.
    else if (byName.length > 1 && company) contact = byName.find((c: any) => String(c.organization_name ?? "").trim().toLowerCase() === company.toLowerCase());
  }
  const wasLender = !!contact && (contact.outreach_segment === "lender" || (contact.tags ?? []).some((t: string) => /^(lender|bank|credit_union)/i.test(String(t))));
  const lender = wasLender || LENDERISH.test(company ?? "") || LENDERISH.test(headline);

  // 2. The company: found by name, else added.
  let companyId: string | null = null;
  let companyAdded = false;
  if (company) {
    const found = (await db.query(
      `SELECT id::text AS id FROM bi_companies
        WHERE lower(btrim(coalesce(operating_name, ''))) = lower($1) OR lower(btrim(legal_name)) = lower($1)
        ORDER BY (kind = 'lender') DESC, created_at LIMIT 1`, [company])).rows[0];
    if (found) companyId = found.id;
    else {
      const ins = await db.query(
        `INSERT INTO bi_companies (legal_name, kind, tags, city, province, country)
         VALUES ($1, $2, $3::text[], $4, $5, $6) RETURNING id::text AS id`,
        [company, lender ? "lender" : "applicant", lender ? ["lender"] : [], loc.city, loc.state, loc.country]);
      companyId = ins.rows[0].id; companyAdded = true;
    }
  }

  // 3. Add or update the contact.
  let contactAdded = false;
  let moved: { from: string | null; to: string } | null = null;
  if (!contact) {
    const ins = await db.query(
      `INSERT INTO bi_contacts (full_name, first_name, last_name, title, company_id, organization_name, linkedin_url, city, state, country, tags, source_first, outreach_segment)
       VALUES ($1, $2, $3, $4, $5::uuid, $6, $7, $8, $9, $10, $11::text[], 'linkedin', $12) RETURNING id::text AS id`,
      [name, first ?? null, rest.join(" ") || null, title, companyId, company, url, loc.city, loc.state, loc.country, lender ? ["lender"] : [], lender ? "lender" : null]);
    contact = { id: ins.rows[0].id, full_name: name };
    contactAdded = true;
    if (salesUrl) await db.query(`UPDATE bi_contacts SET linkedin_sales_url = $2 WHERE id = $1::uuid`, [contact.id, salesUrl]); // BI_SERVER_LI_IF_THEN_v1 - InMail opens their lead page
  } else {
    const oldCo = String(contact.organization_name ?? "").trim();
    if (company && (companyId !== contact.company_id) && oldCo.toLowerCase() !== company.toLowerCase()) moved = { from: oldCo || null, to: company };
    await db.query(
      `UPDATE bi_contacts SET linkedin_url = coalesce($2, linkedin_url), title = coalesce($3, title),
              company_id = coalesce($4::uuid, company_id), organization_name = coalesce($5, organization_name),
              city = coalesce($6, city), state = coalesce($7, state), country = coalesce($8, country),
              linkedin_sales_url = coalesce($9, linkedin_sales_url), updated_at = now()
        WHERE id = $1::uuid`,
      [contact.id, url, title, companyId, company, loc.city, loc.state, loc.country, salesUrl]);
  }

  // 4. A note on the contact, and the PGI register for a lender or bank they moved to.
  const today = new Date().toISOString().slice(0, 10);
  const body = contactAdded ? `Added from LinkedIn${company ? ` (${[title, company].filter(Boolean).join(", ")})` : ""}.`
    : moved ? `Moved from ${moved.from ?? "an unknown company"} to ${moved.to} (LinkedIn, ${today}). Their old work email may no longer work.`
    : `Details checked on LinkedIn (${today}).`;
  await db.query(
    `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
     VALUES (gen_random_uuid(), $1::uuid, $2, $3, 'note', 'linkedin', $4, $5::jsonb)`,
    [contact.id, who.id, who.name ?? "LinkedIn", body, JSON.stringify({ url, sales_url: salesUrl, headline, company, title })]);
  let registered = false;
  if (moved && companyId && lender) {
    const r = await db.query(
      `INSERT INTO bi_pgi_register (company_id, registered_at, registered_reason) VALUES ($1::uuid, now(), $2)
       ON CONFLICT (company_id) DO NOTHING`, [companyId, `${name} moved here from ${moved.from ?? "another lender"}`]);
    registered = (r.rowCount ?? 0) > 0;
  }
  return { contact_id: contact.id, name, title, company, company_id: companyId, contact_added: contactAdded, company_added: companyAdded, moved, registered, summary: body };
}

/** BI_SERVER_SALESNAV_CAPTURE_v1 (Todd 2026-12-13) - the people on the Sales Navigator results page Todd has open (about
 *  25, read by the bookmark from that page only). Each is saved as above; a person who cannot be read is skipped. */
export async function saveCaptureList(db: Db, people: Capture[], who: { id: string | null; name: string | null }) {
  const out = { saved: 0, added: 0, companies_added: 0, moved: 0, skipped: 0, contact_ids: [] as string[] };
  for (const p of people.slice(0, 100)) {
    try {
      const r = await saveCapture(db, p, who);
      out.saved += 1; if (r.contact_added) out.added += 1; if (r.company_added) out.companies_added += 1; if (r.moved) out.moved += 1;
      out.contact_ids.push(r.contact_id);
    } catch { out.skipped += 1; }
  }
  return out;
}
