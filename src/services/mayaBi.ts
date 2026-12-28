// BI_SERVER_MAYA_BI_v1 (Todd 2026-12-27)
//  - conversationFacts: what a PGI application says, for BF-Server's call checker (BI calls run through BF's dialer).
//  - weeklySummary: last week's PGI numbers for the Monday briefing.
//  - openingLine: one researched, specific first line for an outreach email ({{opening_line}}), from the contact's role,
//    their organisation and its own website. Empty when there is nothing real to say. Kept for 90 days.
import OpenAI from "openai";
import { env } from "../platform/env";

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
const money = (n: unknown) => (n == null || !Number.isFinite(Number(n)) ? null : `$${Math.round(Number(n)).toLocaleString("en-US")}`);

export async function conversationFacts(db: Q, who: { phone?: string | null; email?: string | null }) {
  const p10 = String(who.phone ?? "").replace(/\D/g, "").slice(-10);
  const email = String(who.email ?? "").trim().toLowerCase();
  if (p10.length < 10 && !email.includes("@")) return null;
  const a = (await db.query(
    `SELECT a.* FROM bi_applications a LEFT JOIN bi_contacts c ON c.id = a.primary_contact_id
      WHERE ($1 <> '' AND (right(regexp_replace(COALESCE(a.guarantor_phone, ''), '\\D', '', 'g'), 10) = $1
                         OR right(regexp_replace(COALESCE(c.phone_e164, ''), '\\D', '', 'g'), 10) = $1))
         OR ($2 <> '' AND (lower(btrim(COALESCE(a.guarantor_email, ''))) = $2 OR lower(btrim(COALESCE(c.email, ''))) = $2))
      ORDER BY a.updated_at DESC LIMIT 1`, [p10.length === 10 ? p10 : "", email.includes("@") ? email : ""])).rows[0];
  if (!a) return null;
  const line = (label: string, v: unknown) => (v == null || v === "" ? null : `${label}: ${v}`);
  const facts = [
    line("business", a.business_name), line("entity type", a.entity_type), line("industry code", a.naics_code), line("formed", a.formation_date ? String(a.formation_date).slice(0, 10) : null),
    line("country", a.country), line("loan amount", money(a.loan_amount)), line("facility", a.facility_type), line("lender", a.lender_name),
    line("annual revenue", money(a.annual_revenue)), line("EBITDA", money(a.ebitda)), line("total debt", money(a.total_debt)),
    line("monthly debt payments", money(a.monthly_debt_service)), line("collateral value", money(a.collateral_value)),
    line("coverage asked for", money(a.coverage_amount ?? a.pgi_limit)), line("existing personal guarantee", a.has_existing_pg == null ? null : a.has_existing_pg ? `yes${a.existing_pg_amount ? `, ${money(a.existing_pg_amount)}` : ""}` : "no"),
    line("bankruptcy", a.has_bankruptcy == null ? null : a.has_bankruptcy ? "yes" : "no"), line("previous claims", a.has_previous_claims == null ? null : a.has_previous_claims ? "yes" : "no"),
    line("guarantor", a.guarantor_name), line("SBA/CSBFP backed", a.csbfp_backed == null ? null : a.csbfp_backed ? "yes" : "no"),
  ].filter(Boolean);
  return { application_id: String(a.id), facts: `PGI APPLICATION\n${facts.join("\n")}` };
}

export async function saveConversationCheck(db: Q, b: { application_id?: unknown; source?: unknown; source_id?: unknown; source_at?: unknown; flags?: unknown }) {
  const id = String(b.application_id ?? "");
  const source = String(b.source ?? "");
  const sourceId = String(b.source_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id) || !["call", "meeting"].includes(source) || !sourceId) return false;
  const flags = Array.isArray(b.flags) ? b.flags.slice(0, 8) : [];
  const r = await db.query(
    `INSERT INTO bi_conversation_checks (application_id, source, source_id, source_at, flags) VALUES ($1::uuid, $2, $3, $4, $5::jsonb)
     ON CONFLICT (source, source_id) DO NOTHING RETURNING id`, [id, source, sourceId.slice(0, 200), b.source_at ? new Date(String(b.source_at)) : null, JSON.stringify(flags)]);
  return (r.rowCount ?? 0) > 0;
}

export async function listConversationChecks(db: Q, applicationId: string) {
  return (await db.query(
    `SELECT id::text, source, source_id, source_at, flags, reviewed_at, reviewed_by, created_at FROM bi_conversation_checks
      WHERE application_id = $1::uuid AND jsonb_array_length(flags) > 0 ORDER BY COALESCE(source_at, created_at) DESC LIMIT 50`, [applicationId])).rows;
}

export async function weeklySummary(db: Q) {
  const r = (await db.query(`SELECT
      (SELECT count(*)::int FROM bi_applications WHERE created_at > now() - interval '7 days') AS new_applications,
      (SELECT count(*)::int FROM bi_applications WHERE quote_id IS NOT NULL AND updated_at > now() - interval '7 days') AS quotes_ready,
      (SELECT count(*)::int FROM bi_applications WHERE status = 'policy_issued' AND updated_at > now() - interval '7 days') AS policies_bound,
      (SELECT count(*)::int FROM bi_li_actions WHERE kind = 'invite' AND outcome = 'sent' AND done_at > now() - interval '7 days') AS invites_sent,
      (SELECT count(DISTINCT contact_id)::int FROM bi_li_actions WHERE kind = 'accept' AND done_at > now() - interval '7 days') AS accepted,
      (SELECT count(*)::int FROM bi_engagement_events WHERE kind = 'replied' AND at > now() - interval '7 days') AS replies`)).rows[0] ?? {};
  return r;
}

// ------------------------------------------------------------------------------------------------ opening lines
const strip = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, " ").trim();

export async function siteText(url: string, fetcher: typeof fetch = fetch): Promise<string> {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    if (!/\./.test(u.hostname) || /^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname)) return "";
    const r = await fetcher(u.toString(), { signal: AbortSignal.timeout(5000), redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (compatible; BorealRiskBot/1.0)" } });
    if (!r.ok || !/html/i.test(r.headers.get("content-type") ?? "")) return "";
    return strip((await r.text()).slice(0, 300_000)).slice(0, 2500);
  } catch { return ""; }
}

export const OPENING_PROMPT =
  "Write the first line of a short business email from Boreal Risk Management (personal guarantee insurance for business " +
  "borrowers) to a person at a lender or bank. One sentence, under 30 words, specific to them: their role, their bank's " +
  "lending focus, region or something real from their website. No flattery, no exclamation marks, no questions, do not " +
  "mention insurance or Boreal. Only use facts given. If nothing specific is given, reply with exactly NONE.";

type Ask = (system: string, user: string) => Promise<string>;
let client: OpenAI | null | undefined;
const defaultAsk: Ask = async (system, user) => {
  if (client === undefined) client = env.OPENAI_API_KEY ? new OpenAI({ apiKey: env.OPENAI_API_KEY }) : null;
  if (!client) return "NONE";
  const r = await client.chat.completions.create({ model: process.env.OPENING_LINE_MODEL || "gpt-4o-mini", temperature: 0.4,
    messages: [{ role: "system", content: system }, { role: "user", content: user }] });
  return String(r.choices?.[0]?.message?.content ?? "");
};

export function cleanOpening(raw: string): string {
  const s = String(raw ?? "").replace(/\s+/g, " ").replace(/^["'“]|["'”]$/g, "").trim();
  if (!s || /^none\.?$/i.test(s) || s.length > 220 || /insurance|boreal|!/i.test(s)) return "";
  return s;
}

/** The contact's opening line: kept one when fresh, else researched now. Never throws; "" when there is nothing to say. */
export async function openingLine(db: Q, contactId: string, deps: { ask?: Ask; fetcher?: typeof fetch } = {}): Promise<string> {
  try {
    const c = (await db.query(
      `SELECT c.opening_line, c.opening_line_at, c.title, c.organization_name, c.organization_industry, c.city, c.state, c.country, c.email,
              co.website, co.legal_name
         FROM bi_contacts c LEFT JOIN bi_companies co ON co.id = c.company_id WHERE c.id = $1::uuid`, [contactId])).rows[0];
    if (!c) return "";
    if (c.opening_line_at && Date.now() - new Date(c.opening_line_at).getTime() < 90 * 86_400_000) return String(c.opening_line ?? "");
    const domain = String(c.email ?? "").split("@")[1] ?? "";
    const site = c.website || (domain && !/^(gmail|outlook|hotmail|yahoo|icloud|aol)\./i.test(domain) ? domain : "");
    const text = site ? await siteText(String(site), deps.fetcher) : "";
    const facts = [c.title && `Their role: ${c.title}`, (c.organization_name || c.legal_name) && `Organisation: ${c.organization_name || c.legal_name}`,
      c.organization_industry && `Industry: ${c.organization_industry}`, [c.city, c.state, c.country].filter(Boolean).length ? `Location: ${[c.city, c.state, c.country].filter(Boolean).join(", ")}` : null,
      text && `From their website: ${text}`].filter(Boolean).join("\n");
    const line = facts ? cleanOpening(await (deps.ask ?? defaultAsk)(OPENING_PROMPT, facts)) : "";
    await db.query(`UPDATE bi_contacts SET opening_line = $2, opening_line_at = now() WHERE id = $1::uuid`, [contactId, line || null]);
    return line;
  } catch { return ""; }
}
