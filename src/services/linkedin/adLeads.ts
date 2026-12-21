// BI_SERVER_LINKEDIN_AD_LEADS_v1 (Todd 2026-12-21) - a person who fills in a LinkedIn ad lead form for Boreal Risk
// Management. BF-Server reads the form (Lead Sync) and sends the person here. They become (or update) a bi_contact
// tagged lender, or broker when they say they are one, with "linkedin_lead"; the running lender email flow then
// picks them up within the hour (flowAudience: tag + country + an email). The answers go on the contact as a note.
// The follow-up task is made by BF-Server, as for every lead form, so there is one task, not two.
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

export type AdLeadInput = {
  full_name?: unknown; first_name?: unknown; last_name?: unknown; email?: unknown; phone?: unknown; company?: unknown;
  title?: unknown; city?: unknown; state?: unknown; country?: unknown; form_name?: unknown; answers?: unknown;
};

const txt = (v: unknown, max: number) => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s ? s.slice(0, max) : null;
};

/** "US", "USA", "United States" -> "United States"; "CA", "Canada" -> "Canada". The ads are for US lenders, so a form
 *  without a country is taken as the US (a blank country would put them in the Canada flow). */
export function adLeadCountry(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase().replace(/\./g, "");
  if (["ca", "can", "canada"].includes(s)) return "Canada";
  if (!s || ["us", "usa", "united states", "united states of america"].includes(s)) return "United States";
  return String(v).trim().slice(0, 80);
}

/** Broker when their title, firm or an answer says so; otherwise lender (banks get the lender emails too). */
export function adLeadAudience(p: AdLeadInput): "lender" | "broker" {
  const answers = Array.isArray(p.answers) ? p.answers.map((a: any) => `${a?.question ?? ""} ${a?.answer ?? ""}`).join(" ") : "";
  return /\bbroker/i.test([p.title, p.company, answers].map((x) => String(x ?? "")).join(" ")) ? "broker" : "lender";
}

export async function takeAdLead(db: Db, p: AdLeadInput): Promise<{ id: string; created: boolean; audience: string } | { problem: string }> {
  const email = txt(p.email, 320)?.toLowerCase() ?? null;
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { problem: "An email is needed for the lender email flow." };
  const first = txt(p.first_name, 100), last = txt(p.last_name, 100);
  const name = txt(p.full_name, 200) ?? ([first, last].filter(Boolean).join(" ") || null);
  const audience = adLeadAudience(p);
  const tags = [audience, "linkedin_lead"];
  const country = adLeadCountry(p.country);
  const vals = [txt(p.title, 200), txt(p.company, 200), txt(p.phone, 40), txt(p.state, 80), country];
  const ex = (await db.query(`SELECT id::text FROM bi_contacts WHERE lower(btrim(email)) = $1 ORDER BY created_at LIMIT 1`, [email])).rows[0];
  let id: string, created: boolean;
  if (ex) {
    id = String(ex.id); created = false;
    await db.query(
      `UPDATE bi_contacts SET tags = (SELECT array_agg(DISTINCT t) FROM unnest(coalesce(tags, '{}') || $2::text[]) t),
              title = coalesce(nullif(btrim(title), ''), $3), organization_name = coalesce(nullif(btrim(organization_name), ''), $4),
              phone_e164 = coalesce(nullif(btrim(phone_e164), ''), $5), state = coalesce(nullif(btrim(state), ''), $6),
              country = coalesce(nullif(btrim(country), ''), $7), updated_at = now()
        WHERE id = $1::uuid`, [id, tags, ...vals]);
  } else {
    const parts = String(name ?? email).split(/\s+/);
    id = String((await db.query(
      `INSERT INTO bi_contacts (full_name, first_name, last_name, email, tags, title, organization_name, phone_e164, state, country, source_first, lifecycle_stage)
       VALUES ($1, $2, $3, $4, $5::text[], $6, $7, $8, $9, $10, 'linkedin_ad', 'lead') RETURNING id::text`,
      [name ?? email, first ?? parts[0] ?? null, last ?? (parts.slice(1).join(" ") || null), email, tags, ...vals])).rows[0].id);
    created = true;
  }
  const answers = Array.isArray(p.answers) ? p.answers.filter((a: any) => a?.question && a?.answer).slice(0, 30) : [];
  const body = [`Filled in the LinkedIn ad form "${txt(p.form_name, 200) ?? "lead form"}". Added to the ${audience} email flow.`,
    ...answers.map((a: any) => `${String(a.question).slice(0, 200)}: ${String(a.answer).slice(0, 1000)}`)].join("\n");
  await db.query(
    `INSERT INTO bi_contact_activity (id, contact_id, actor_id, actor_name, event_type, outcome, body, meta)
     VALUES (gen_random_uuid(), $1::uuid, NULL, 'LinkedIn ads', 'note', 'lead_form', $2, $3::jsonb)`,
    [id, body, JSON.stringify({ source: "linkedin_ad", form_name: txt(p.form_name, 200), answers })]);
  return { id, created, audience };
}
