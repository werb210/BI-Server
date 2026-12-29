// BI_SERVER_AUTO_REPLY_RULES_v1 (Todd 2026-12-20, Sunday list items 10-12)
//  - a help desk that answers a flow email with a ticket (e.g. Bangor Support) is taken out of the flow: every email
//    opens another ticket there;
//  - a person whose out-of-office gives a return date is paused until the morning after it, not emailed while away;
//  - shared inboxes (lending@, info@, support@ ...) stay in the CRM but get no flow emails.

const HELP_DESK = [
  /\bticket\b/i, /\bcase\s*(#|number|no\.?)\s*\w+/i, /\[#?\d{3,}\]/, /\brequest\s+(has\s+been\s+)?(received|logged|created)\b/i,
  /\bhelp\s*desk\b/i, /\bservice\s*desk\b/i, /\bsupport\s+(team|request)\b/i, /\bwe\s+have\s+received\s+your\s+(request|email|message)\b/i,
  /\bincident\s*(#|number)/i, /\bzendesk|freshdesk|servicenow|jira\s+service/i,
];
export function isHelpDeskReply(r: { from?: string; subject?: string | null; snippet?: string | null }): boolean {
  const text = `${r.subject ?? ""}\n${r.snippet ?? ""}`;
  const box = String(r.from ?? "").toLowerCase().split("@")[0] ?? "";
  if (/^(support|helpdesk|help|servicedesk|service-desk|tickets?|itsupport|it-support)$/.test(box)) return true;
  return HELP_DESK.some((re) => re.test(text));
}

/** Mailboxes that belong to a team, not a person. */
const ROLE_BOXES = new Set([
  "info", "lending", "loans", "loan", "support", "help", "helpdesk", "service", "customerservice", "contact", "contactus", "hello",
  "admin", "office", "sales", "marketing", "mail", "inquiries", "inquiry", "enquiries", "general", "team", "frontdesk", "reception",
  "noreply", "no-reply", "donotreply", "accounts", "billing", "careers", "hr", "jobs", "commercial", "mortgage", "mortgages", "banking",
]);
export function isRoleAddress(email: string | null | undefined): boolean {
  const local = String(email ?? "").trim().toLowerCase().split("@")[0] ?? "";
  return ROLE_BOXES.has(local.replace(/[._]/g, ""));
}
/** SQL for "this email is a shared inbox" over a column, for audience queries. */
export const ROLE_ADDRESS_SQL = (col: string) =>
  `lower(regexp_replace(split_part(${col}, '@', 1), '[._]', '', 'g')) = ANY(ARRAY[${[...ROLE_BOXES].map((b) => `'${b}'`).join(",")}])`;

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
/** The date an out-of-office says the person is back, or null. `now` decides the year for dates written without one. */
export function returnDate(text: string, now: Date): Date | null {
  const t = text.replace(/\s+/g, " ");
  // BI_SERVER_OOO_DATES_v1 - "the bank ... will re-open on Monday, December 28th" is a return date too.
  const cue = /(back|return(ing)?|returns|re-?open(s|ing)?|in the office|out of (the )?office|away|until|through|thru|till)\b/i;
  if (!cue.test(t)) return null;
  const pick = (y: number | null, m: number, d: number): Date | null => {
    if (m < 0 || m > 11 || d < 1 || d > 31) return null;
    let year = y ?? now.getUTCFullYear();
    if (year < 100) year += 2000;
    let dt = new Date(Date.UTC(year, m, d, 15, 0, 0));
    if (y == null && dt.getTime() < now.getTime() - 3 * 86_400_000) dt = new Date(Date.UTC(year + 1, m, d, 15, 0, 0));
    return dt;
  };
  // BI_SERVER_OOO_DATES_v1 - a range ("out Dec 24-Jan 4 2026", "December 21st through the 25th") gives its END date; an end
  // earlier in the year than the start (Dec 24-Jan 4) is in the next year, even when they typed this year.
  const M = "(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?";
  const mon = (x: string) => MONTHS[x.toLowerCase().slice(0, x.toLowerCase().startsWith("sept") ? 4 : 3)];
  let best: Date | null = null;
  const keep = (d: Date | null) => {
    // BI_SERVER_OOO_LATEST_DATE_v1 (Todd 2026-12-29) - "through Wed Dec 30th, and will return Thu Dec 31st" or "until Jan 1st
    // ... back Monday January 4th": the LATEST date in the reply is when they are back. Ignore dates far off (a signature's
    // "since 1998", next year's conference).
    if (!d || d.getTime() < now.getTime() - 3 * 86_400_000 || d.getTime() > now.getTime() + 180 * 86_400_000) return;
    if (!best || d.getTime() > best.getTime()) best = d;
  };
  const range = t.match(new RegExp(`\\b${M}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|to|through|thru)\\s*(?:the\\s+)?(?:${M}\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "i"));
  if (range) {
    const m1 = mon(range[1]), d1 = Number(range[2]);
    const m2 = range[3] ? mon(range[3]) : m1, d2 = Number(range[4]);
    const year = range[5] ? Number(range[5]) : null;
    const end = pick(year, m2, d2);
    if (end) {
      if (m2 * 100 + d2 < m1 * 100 + d1) end.setUTCFullYear(end.getUTCFullYear() + (year == null && end.getTime() > now.getTime() ? 0 : 1));
      keep(end);
    }
  }
  const after = t.match(/(?:back|return(?:ing)?|returns|re-?open(?:s|ing)?|until|through|thru|till|in the office)[^.]{0,40}?/i);
  const scope = after ? t.slice(after.index ?? 0) : t;
  for (const named of scope.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/gi))
    keep(pick(named[3] ? Number(named[3]) : null, mon(named[1]), Number(named[2])));
  for (const dayFirst of scope.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?(?:,?\s+(\d{4}))?/gi))
    keep(pick(dayFirst[3] ? Number(dayFirst[3]) : null, mon(dayFirst[2]), Number(dayFirst[1])));
  // 1/4/27, 1-4-27 and 01.04.2027 (month first, as North American replies write them); not phone numbers.
  for (const numeric of scope.matchAll(/(?<![\d-])(\d{1,2})([\/.-])(\d{1,2})(?:\2(\d{2}|\d{4}))?(?![\d-])/g))
    keep(pick(numeric[4] ? Number(numeric[4]) : null, Number(numeric[1]) - 1, Number(numeric[3])));
  return best;
}

/** When a paused person's emails start again: the next weekday after they are back, 9 am Alberta (15:00 UTC in winter). */
export function resumeAt(back: Date): Date {
  const d = new Date(back.getTime() + 86_400_000);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(15, 0, 0, 0);
  return d;
}
