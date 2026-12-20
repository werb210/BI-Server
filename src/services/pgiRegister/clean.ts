// BI_SERVER_REGISTER_CLEAN_v1 (Todd 2026-12-20) - tidy what the register shows PGI: no job titles or postal codes in the
// location, no LinkedIn badge text in a contact, no registered-agent names as contacts, and no "firms" that are only a
// person's own job description (e.g. "Independent Consultant").

const TITLE_WORDS = /\b(officer|president|manager|director|vp|svp|evp|avp|chief|ceo|cfo|coo|cro|lender|lending|loan|banker|banking|head|senior|sr\.?|vice|partner|associate|analyst|underwriter|executive|specialist|consultant|advisor|adviser|owner|founder)\b/i;
const LINKEDIN_JUNK = [
  /\b(1st|2nd|3rd\+?)\s+degree\s+connection\b/gi,
  /\blinkedin\s+premium\s+member\b/gi,
  /\bpremium\s+member\b/gi,
  /\bopen\s+to\s+work\b/gi,
  /\bview\s+profile\b/gi,
  /·\s*(1st|2nd|3rd\+?)\b/gi,
];
const AGENT_NAMES = /^(csc|c\s*s\s*c|ct\s+corporation|corporation\s+service\s+company|registered\s+agent|national\s+registered\s+agents?)$/i;
const NOT_A_FIRM = /^(independent\s+consultant|self[\s-]*employed|freelance(r)?|retired|consultant|independent|n\/?a|none|unknown|stealth|confidential)$/i;

const squash = (s: string) => s.replace(/\s+/g, " ").replace(/\s*[,·|-]\s*$/g, "").replace(/^\s*[,·|-]\s*/g, "").trim();

/** One location part (city, state or country) or null when it is really a job title or noise. */
export function cleanPlace(v: string | null | undefined): string | null {
  let s = String(v ?? "").trim();
  if (!s) return null;
  if (TITLE_WORDS.test(s)) return null;
  s = s.replace(/\(.*$/, "").replace(/\b\d{5}(-\d{4})?\b/g, "").replace(/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/g, "");
  s = squash(s);
  return s || null;
}

/** A contact's name or title without LinkedIn badge text; null when nothing real is left. */
export function cleanPersonText(v: string | null | undefined): string | null {
  let s = String(v ?? "");
  for (const re of LINKEDIN_JUNK) s = s.replace(re, " ");
  s = squash(s);
  return s || null;
}

export const isAgentName = (v: string | null | undefined) => AGENT_NAMES.test(String(v ?? "").trim());
export const isNotAFirm = (v: string | null | undefined) => NOT_A_FIRM.test(String(v ?? "").trim());

/** A reason as it is grouped in the weekly summary: every "X moved here from Y" counts as one kind. */
export function reasonGroup(reason: string | null | undefined): string {
  const r = String(reason ?? "").trim() || "other";
  return / moved here from /i.test(r) ? "moved here from another lender (LinkedIn)" : r;
}

type Row = { company: string; city: string | null; region: string | null; country: string | null; people: Array<{ name: string | null; title: string | null }> };

/** The rows PGI sees, tidied. Rows are never invented or re-dated; a non-firm row is left out of what is shown. */
export function cleanRows<T extends Row>(rows: T[]): T[] {
  return rows.filter((r) => !isNotAFirm(r.company)).map((r) => {
    const city = cleanPlace(r.city), region = cleanPlace(r.region), country = cleanPlace(r.country);
    const people = r.people
      .map((p) => ({ ...p, name: cleanPersonText(p.name), title: cleanPersonText(p.title) }))
      .filter((p) => !isAgentName(p.name))
      .map((p) => (p.name ? p : { ...p, title: null }));
    return { ...r, city, region: region && region !== city ? region : null, country, people };
  });
}
