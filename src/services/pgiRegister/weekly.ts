// BI_SERVER_REGISTER_WEEKLY_v1 (Todd 2026-12-15) - every Friday morning (Alberta time) PGI America gets a dated email:
// Boreal's section 5.1 registration statement, the firms registered in the last 7 days, and the full register as a
// CSV file. Each send is recorded in bi_pgi_register_sends as Boreal's proof of registration "in writing".
import { registerReport, type Db } from "./register";

export const REGISTRATION_TEXT =
  "Boreal Risk Management (2630108 Alberta Ltd.) registers each firm listed below with PGI America Ltd. as a prospect under section 5.1 of the Marketing and Distribution Agreement between them dated December 2026, effective on the registered date shown for that firm.";

const TZ = "America/Regina"; // Alberta winter time; never America/Edmonton in server code
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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
  attachments: Array<{ content: string; filename: string; type: string; disposition: "attachment" }> }) => Promise<unknown>;

/** Build and send the email to `to` (and a copy to `cc`), and record it. */
export async function sendWeekly(db: Db, mail: Mailer, opts: { to: string; cc: string | null; now: Date; test: boolean; weekKey: string | null }): Promise<{ firms: number; newFirms: number }> {
  const rows = await registerReport(db);
  const since = opts.now.getTime() - 7 * 86_400_000;
  const fresh = rows.filter((r: any) => new Date(r.registered_at).getTime() >= since).sort((a: any, b: any) => String(a.registered_at).localeCompare(String(b.registered_at)));
  const asOf = day(opts.now.toISOString());
  const subject = `${opts.test ? "[Test] " : ""}Boreal registrations under section 5.1 - week ending ${asOf}`;
  const lines = fresh.map((r: any) => `${r.company} - ${[where(r), r.website, contact(r)].filter(Boolean).join(" - ")} - registered ${day(r.registered_at)}`);
  const text = [
    "To PGI America Ltd.", "", REGISTRATION_TEXT, "",
    fresh.length ? `Firms registered in the last 7 days (${fresh.length}):` : "No new firms were registered in the last 7 days.",
    ...lines, "",
    `The attached file lists all ${rows.length} firms registered to date, with the date and reason for each.`, "",
    "Boreal Risk Management", "This offer is void where prohibited.",
  ].join("\n");
  const html = `<p>To PGI America Ltd.</p><p><strong>${esc(REGISTRATION_TEXT)}</strong></p>`
    + (fresh.length ? `<p>Firms registered in the last 7 days (${fresh.length}):</p><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "<p>No new firms were registered in the last 7 days.</p>")
    + `<p>The attached file lists all ${rows.length} firms registered to date, with the date and reason for each.</p><p>Boreal Risk Management</p><p style="font-size:12px;color:#6b7280">This offer is void where prohibited.</p>`;
  const attachments = [{ content: Buffer.from("﻿" + registerCsv(rows), "utf8").toString("base64"), filename: `boreal-registrations-${asOf.replace(/[ ,]+/g, "-")}.csv`, type: "text/csv", disposition: "attachment" as const }];
  // BI_SERVER_REGISTER_WEEKLY_v2 - the copy line may list several people (Todd and Andrew), comma-separated.
  const copies = String(opts.cc ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  for (const addr of [opts.to, ...copies]) {
    await mail({ to: addr, subject, html, text, transactional: true, replyTo: copies[0], attachments });
  }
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
