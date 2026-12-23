// BI_SERVER_REGISTER_WEEKLY_v1 (Todd 2026-12-15) - every Friday morning (Alberta time) PGI America gets a dated email:
// Boreal's section 5.1 registration statement, the firms registered in the last 7 days, and the full register as a
// CSV file. Each send is recorded in bi_pgi_register_sends as Boreal's proof of registration "in writing".
import { registerReport, type Db } from "./register";
import { reasonGroup } from "./clean"; // BI_SERVER_REGISTER_CLEAN_v1

export const REGISTRATION_TEXT =
  "Boreal Risk Management (2630108 Alberta Ltd.) registers each firm listed below with PGI America Ltd. as a prospect under section 5.1 of the Marketing and Distribution Agreement between them dated December 2026, effective on the registered date shown for that firm.";

const TZ = "America/Regina"; // Alberta winter time; never America/Edmonton in server code
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const day = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString("en-CA", { timeZone: TZ, year: "numeric", month: "short", day: "numeric" }) : "");
const where = (r: any) => [r.city, r.region, r.country].filter(Boolean).join(", ");
const contact = (r: any) => { const p = r.people?.[0]; return p?.name ? [p.name, p.title].filter(Boolean).join(", ") : ""; };

export type WeeklySettings = { enabled: boolean; to_address: string | null; cc_address: string | null };
export async function weeklySettings(db: Db): Promise<WeeklySettings> {
  const r = await db.query(`SELECT enabled, to_address, cc_address FROM bi_pgi_register_weekly WHERE id = 1`);
  return r.rows[0] ?? { enabled: false, to_address: null, cc_address: null };
}
export async function saveWeeklySettings(db: Db, s: WeeklySettings, by: string | null): Promise<void> {
  await db.query(
    `INSERT INTO bi_pgi_register_weekly (id, enabled, to_address, cc_address, updated_by, updated_at) VALUES (1, $1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, to_address = EXCLUDED.to_address, cc_address = EXCLUDED.cc_address,
       updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [s.enabled, s.to_address, s.cc_address, by],
  );
}

/** Local Friday key (e.g. "2026-12-18") and whether it is a Friday at or after 9 am in Alberta. */
export function fridayKey(now: Date): { key: string; due: boolean } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(now).map((p) => [p.type, p.value]));
  return { key: `${parts.year}-${parts.month}-${parts.day}`, due: parts.weekday === "Fri" && Number(parts.hour) >= 9 };
}

export function registerCsv(rows: any[]): string {
  const q = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ["Firm", "Location", "Website", "Registered", "Registered because", "Contact", "Contact email", "Stage"];
  const out = [q(REGISTRATION_TEXT), "", head.join(",")];
  for (const r of rows) out.push([r.company, where(r), r.website ?? "", day(r.registered_at), r.registered_reason, contact(r), r.people?.[0]?.email ?? "", r.stage].map(q).join(","));
  return out.join("\r\n");
}

export type Mailer = (m: { to: string; subject: string; html: string; text: string; transactional: true; replyTo?: string;
  cc?: string[]; fromEmail?: string; fromName?: string; customArgs?: Record<string, string>;
  attachments: Array<{ content: string; filename: string; type: string; disposition: "attachment" }> }) => Promise<unknown>;

// BI_SERVER_REGISTER_WEEKLY_v3 (Todd 2026-12-17) - easier to use: a summary at the top, the week's firms as a table
// (newest first, the first 100 in the email), and an Excel workbook (this week, and everything registered) in place of
// the CSV, with the registration statement at the top of each sheet, frozen headings and filters.
const BODY_ROWS = 100;
const sortNewest = (a: any, b: any) => String(b.registered_at).localeCompare(String(a.registered_at)) || String(a.company).localeCompare(String(b.company));
const site = (w: string | null | undefined) => { const v = String(w ?? "").trim(); return v ? (/^https?:\/\//i.test(v) ? v : `https://${v}`) : ""; };

/** How many firms were registered for each reason, most first. */
export function reasonCounts(rows: any[]): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const r of rows) { const k = reasonGroup(r.registered_reason); m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const LI_WORD: Record<string, string> = { visit: "profile viewed", message: "message sent", video: "video message sent", inmail: "InMail sent", read: "read our message", replied: "replied" };
/** BI_SERVER_UNIPILE_v1 - "2026-12-21 message sent (Jane Doe); 2026-12-22 read our message (Jane Doe)". */
export function linkedinLine(list: Array<{ at: string; kind: string; person: string | null }> | undefined): string {
  return (list ?? []).map((x) => `${String(x.at).slice(0, 10)} ${LI_WORD[x.kind] ?? x.kind}${x.person ? ` (${x.person})` : ""}`).join("; ");
}
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** The workbook: "This week" and "All registered", each with the statement on top, frozen headings and filters. */
export async function registerWorkbook(fresh: any[], all: any[], asOf: string): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Boreal Risk Management";
  const cols = [
    { h: "Registered", w: 13 }, { h: "Firm", w: 34 }, { h: "Website", w: 30 }, { h: "City", w: 16 }, { h: "State", w: 9 }, { h: "Country", w: 9 },
    { h: "Registered because", w: 30 }, { h: "Contact", w: 24 }, { h: "Title", w: 34 }, { h: "Contact email", w: 30 }, { h: "Stage", w: 14 },
    { h: "LinkedIn activity", w: 60 }, // BI_SERVER_UNIPILE_v1
  ];
  const add = (name: string, rows: any[]) => {
    const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 4 }] });
    cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.w; });
    ws.mergeCells(1, 1, 1, cols.length);
    const s = ws.getCell(1, 1);
    s.value = REGISTRATION_TEXT; s.font = { bold: true }; s.alignment = { wrapText: true, vertical: "top" };
    ws.getRow(1).height = 48;
    ws.getCell(2, 1).value = `${rows.length} firm${rows.length === 1 ? "" : "s"} - as of ${asOf}`;
    ws.getCell(2, 1).font = { italic: true, color: { argb: "FF6B7280" } };
    const head = ws.getRow(4);
    cols.forEach((c, i) => { const cell = head.getCell(i + 1); cell.value = c.h; cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B1F3A" } }; });
    rows.forEach((r: any, i: number) => {
      const p = r.people?.[0] ?? {};
      const row = ws.getRow(5 + i);
      row.values = [new Date(r.registered_at), r.company, r.website ?? "", r.city ?? "", r.region ?? "", r.country ?? "", r.registered_reason ?? "",
        p.name ?? "", p.title ?? "", p.email ?? "", r.stage ?? "", linkedinLine(r.linkedin)];
      row.getCell(1).numFmt = "yyyy-mm-dd";
      const url = site(r.website);
      if (url) row.getCell(3).value = { text: String(r.website), hyperlink: url };
    });
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: cols.length } };
  };
  add("This week", fresh);
  add("All registered", [...all].sort(sortNewest));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Build and send the email to `to` (and a copy to `cc`), and record it. */
export async function sendWeekly(db: Db, mail: Mailer, opts: { to: string; cc: string | null; now: Date; test: boolean; weekKey: string | null }): Promise<{ firms: number; newFirms: number }> {
  const rows = await registerReport(db);
  const since = opts.now.getTime() - 7 * 86_400_000;
  const fresh = rows.filter((r: any) => new Date(r.registered_at).getTime() >= since).sort(sortNewest);
  const asOf = day(opts.now.toISOString());
  const subject = `${opts.test ? "[Test] " : ""}Boreal registrations under section 5.1 - week ending ${asOf}`;
  const shown = fresh.slice(0, BODY_ROWS);
  const more = fresh.length - shown.length;
  const reasons = reasonCounts(fresh);
  const fileName = `boreal-registrations-${asOf.replace(/[ ,]+/g, "-")}.xlsx`;
  const summary = fresh.length
    ? `${fresh.length} firm${fresh.length === 1 ? "" : "s"} registered this week; ${rows.length} registered in total.`
    : `No new firms were registered this week; ${rows.length} registered in total.`;
  const lines = shown.map((r: any) => `${day(r.registered_at)} - ${r.company} - ${[where(r), r.website, contact(r)].filter(Boolean).join(" - ")} - ${r.registered_reason}`);
  const text = [
    "To PGI America Ltd.", "", REGISTRATION_TEXT, "", summary,
    ...(reasons.length ? ["", "How they were registered this week:", ...reasons.map(([k, n]) => `  ${k}: ${n}`)] : []),
    ...(shown.length ? ["", "Registered this week (newest first):", ...lines] : []),
    ...(more > 0 ? [`...and ${more} more in the attached workbook.`] : []), "",
    `The attached Excel workbook (${fileName}) has two sheets: this week's firms, and all ${rows.length} firms registered to date, with the date, reason and contact for each.`, "",
    "Boreal Risk Management",
  ].join("\n");
  const TD = 'style="padding:6px 8px;border-bottom:1px solid #e5e7eb;vertical-align:top;font-size:13px"';
  const TH = 'style="padding:6px 8px;text-align:left;background:#0B1F3A;color:#fff;font-size:12px"';
  const firm = (r: any) => { const u = site(r.website); return u ? `<a href="${esc(u)}" style="color:#1d4ed8">${esc(r.company)}</a>` : esc(r.company); };
  const person = (r: any) => { const p = r.people?.[0]; return p?.name ? `${esc(p.name)}${p.title ? `<br/><span style="color:#6b7280">${esc(p.title)}</span>` : ""}` : ""; };
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0B1F3A;max-width:900px">`
    + `<p>To PGI America Ltd.</p>`
    + `<p style="border-left:4px solid #0B1F3A;background:#f1f5f9;padding:10px 12px;font-weight:bold">${esc(REGISTRATION_TEXT)}</p>`
    + `<table cellspacing="0" cellpadding="0" style="margin:12px 0"><tr>`
    + `<td style="padding:10px 18px;background:#eef2ff;border-radius:8px;text-align:center"><div style="font-size:26px;font-weight:bold">${fresh.length}</div><div style="font-size:12px;color:#374151">registered this week</div></td><td style="width:12px"></td>`
    + `<td style="padding:10px 18px;background:#f1f5f9;border-radius:8px;text-align:center"><div style="font-size:26px;font-weight:bold">${rows.length}</div><div style="font-size:12px;color:#374151">registered in total</div></td></tr></table>`
    + (reasons.length ? `<p style="margin:12px 0 4px;font-weight:bold">How they were registered this week</p><table cellspacing="0" style="border-collapse:collapse">${reasons.map(([k, n]) => `<tr><td ${TD}>${esc(k)}</td><td ${TD} align="right"><strong>${n}</strong></td></tr>`).join("")}</table>` : "")
    + (shown.length ? `<p style="margin:16px 0 4px;font-weight:bold">Registered this week (newest first${more > 0 ? `, first ${shown.length}` : ""})</p>`
      + `<table cellspacing="0" style="border-collapse:collapse;width:100%"><tr><th ${TH}>Registered</th><th ${TH}>Firm</th><th ${TH}>Location</th><th ${TH}>Contact</th><th ${TH}>Registered because</th></tr>`
      + shown.map((r: any) => `<tr><td ${TD}>${esc(day(r.registered_at))}</td><td ${TD}>${firm(r)}</td><td ${TD}>${esc(where(r))}</td><td ${TD}>${person(r)}</td><td ${TD}>${esc(r.registered_reason)}</td></tr>`).join("")
      + `</table>` : "")
    + (more > 0 ? `<p style="color:#374151">...and ${more} more in the attached workbook.</p>` : "")
    + `<p>The attached Excel workbook has two sheets: this week's firms, and all ${rows.length} firms registered to date, with the date, reason and contact for each. Both can be sorted and filtered.</p>`
    + `<p>Boreal Risk Management</p></div>`;
  const workbook = await registerWorkbook(fresh, rows, asOf);
  const attachments = [{ content: workbook.toString("base64"), filename: fileName, type: XLSX_TYPE, disposition: "attachment" as const }];
  // BI_SERVER_REGISTER_WEEKLY_v2 - the copy line may list several people (Todd and Andrew), comma-separated.
  const copies = String(opts.cc ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  // BI_SERVER_REGISTER_WEEKLY_v4 (Todd 2026-12-23) - the Dec 18 email reached Todd but not Craig. Now ONE email goes to
  // PGI America with Todd and Andrew copied on it (so everyone sees who received it and a reply reaches all), sent from
  // the first copy address when it is a boreal.financial person rather than the marketing sender, and tagged so
  // SendGrid's delivered / bounced / dropped events for it are tied back to this send and shown on the register page.
  const sender = copies.find((x) => /@boreal\.financial$/i.test(x));
  await mail({ to: opts.to, ...(copies.length ? { cc: copies.filter((x) => x.toLowerCase() !== opts.to.toLowerCase()) } : {}),
    subject, html, text, transactional: true, replyTo: copies[0],
    ...(sender ? { fromEmail: sender, fromName: "Boreal Risk Management" } : {}),
    customArgs: { bi_register: opts.test ? "test" : "1" }, attachments });
  await db.query(`INSERT INTO bi_pgi_register_sends (to_address, cc_address, firms, new_firms, is_test, week_key) VALUES ($1, $2, $3, $4, $5, $6)`,
    [opts.to, opts.cc, rows.length, fresh.length, opts.test, opts.weekKey]);
  return { firms: rows.length, newFirms: fresh.length };
}

/** The timed check: on Friday after 9 am, send once if switched on and not yet sent this Friday. */
export async function runWeeklyTick(db: Db, mail: Mailer, now = new Date()): Promise<boolean> {
  const { key, due } = fridayKey(now);
  if (!due) return false;
  const s = await weeklySettings(db);
  if (!s.enabled || !s.to_address) return false;
  const done = await db.query(`SELECT 1 FROM bi_pgi_register_sends WHERE week_key = $1 AND NOT is_test LIMIT 1`, [key]);
  if (done.rows.length) return false;
  await sendWeekly(db, mail, { to: s.to_address, cc: s.cc_address, now, test: false, weekKey: key });
  return true;
}

/** BI_SERVER_REGISTER_WEEKLY_v4 - what SendGrid reported for each recent send, per address: the last of delivered,
 *  deferred, bounce, dropped or blocked within two days of the send. */
export async function deliveryFor(db: Db, sends: Array<{ sent_at: string; to_address: string; cc_address: string | null }>): Promise<Array<Array<{ email: string; status: string; at: string | null; reason: string | null }>>> {
  const out = [];
  for (const s of sends) {
    const addrs = [s.to_address, ...String(s.cc_address ?? "").split(",")].map((x) => x.trim().toLowerCase()).filter((x) => /@/.test(x));
    const r = addrs.length ? await db.query(
      `SELECT DISTINCT ON (lower(email)) lower(email) AS email, event_type, created_at, detail FROM bi_marketing_send_events
        WHERE lower(email) = ANY($1::text[]) AND created_at BETWEEN $2::timestamptz - interval '5 minutes' AND $2::timestamptz + interval '2 days'
          AND event_type IN ('delivered','deferred','bounce','dropped','blocked','processed')
        ORDER BY lower(email), CASE event_type WHEN 'bounce' THEN 0 WHEN 'dropped' THEN 0 WHEN 'blocked' THEN 0 WHEN 'delivered' THEN 1 WHEN 'deferred' THEN 2 ELSE 3 END, created_at DESC`,
      [addrs, s.sent_at]) : { rows: [] };
    const by = new Map(r.rows.map((x: any) => [x.email, x]));
    out.push(addrs.map((email) => { const x: any = by.get(email);
      let reason: string | null = null; try { reason = x ? (JSON.parse(x.detail ?? "{}").reason ?? null) : null; } catch { reason = null; }
      return { email, status: x ? String(x.event_type) : "no report", at: x ? String(x.created_at) : null, reason }; }));
  }
  return out;
}
