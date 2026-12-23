// BI_SERVER_REGISTER_WEEKLY_v1
import { describe, it, expect, vi } from "vitest";
import { fridayKey, runWeeklyTick, registerCsv, REGISTRATION_TEXT } from "../weekly";

const ROWS = vi.hoisted(() => [
  { company: "Prairie Bank", city: "Fargo", region: "ND", country: "US", website: "prairie.test", registered_at: new Date(Date.UTC(2026, 11, 16, 15)).toISOString(), registered_reason: "clicked a link", stage: "Clicked", people: [{ name: "Sam Lee", title: "SVP", email: "sam@prairie.test" }] },
  { company: "Old Bank", city: null, region: null, country: "US", website: null, registered_at: new Date(Date.UTC(2026, 10, 1)).toISOString(), registered_reason: "replied", stage: "Replied", people: [] },
]);
vi.mock("../register", async (orig) => ({ ...(await orig<any>()), registerReport: vi.fn(async () => ROWS) }));

function fakeDb(o: { settings?: any; sentThisWeek?: boolean }) {
  const inserts: any[] = [];
  return { inserts, query: vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes("FROM bi_pgi_register_weekly")) return { rows: o.settings ? [o.settings] : [] };
    if (sql.includes("INSERT INTO bi_pgi_register_sends")) { inserts.push(params); return { rows: [] }; }
    if (sql.includes("FROM bi_pgi_register_sends")) return { rows: o.sentThisWeek ? [{ x: 1 }] : [] };
    return { rows: [] };
  }) };
}

describe("weekly registration email to PGI America", () => {
  const fri10 = new Date("2026-12-18T16:00:00Z"); // Friday 10:00 in Alberta
  it("is due on Friday from 9 am Alberta time only", () => {
    expect(fridayKey(fri10)).toEqual({ key: "2026-12-18", due: true });
    expect(fridayKey(new Date("2026-12-18T14:00:00Z")).due).toBe(false); // 8 am
    expect(fridayKey(new Date("2026-12-17T16:00:00Z")).due).toBe(false); // Thursday
  });
  it("sends once on Friday to PGI and the copy address, with the statement, the new firms and the CSV, and records it", async () => {
    const db = fakeDb({ settings: { enabled: true, to_address: "notices@pgi.test", cc_address: "todd@boreal.test, andrew@boreal.test" } });
    const mail = vi.fn(async (_m: any) => undefined);
    expect(await runWeeklyTick(db as any, mail, fri10)).toBe(true);
    // BI_SERVER_REGISTER_WEEKLY_v4 - one email to PGI America, with Todd and Andrew copied on it.
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0]![0].to).toBe("notices@pgi.test");
    expect(mail.mock.calls[0]![0].cc).toEqual(["todd@boreal.test", "andrew@boreal.test"]);
    expect(mail.mock.calls[0]![0].customArgs).toEqual({ bi_register: "1" });
    const m = mail.mock.calls[0]![0];
    expect(m.text).toContain(REGISTRATION_TEXT);
    expect(m.text).toContain("Prairie Bank - Fargo, ND, US - prairie.test - Sam Lee, SVP - clicked a link");
    expect(m.text).toContain("1 firm registered this week; 2 registered in total.");
    expect(m.html).toContain("<th");
    expect(m.html).toContain('href="https://prairie.test"');
    expect(m.text).not.toContain("Old Bank -");
    expect(m.text).toContain("all 2 firms");
    // BI_SERVER_REGISTER_WEEKLY_v3 - an Excel workbook: this week, and everything registered.
    expect(m.attachments[0].filename).toMatch(/\.xlsx$/);
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(m.attachments[0].content, "base64") as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["This week", "All registered"]);
    expect(String(wb.getWorksheet("This week")!.getCell(1, 1).value)).toContain("section 5.1");
    expect(wb.getWorksheet("This week")!.getCell(5, 2).value).toBe("Prairie Bank");
    expect(wb.getWorksheet("All registered")!.getRow(6).getCell(2).value).toBe("Old Bank");
    expect(db.inserts[0]).toEqual(["notices@pgi.test", "todd@boreal.test, andrew@boreal.test", 2, 1, false, "2026-12-18"]);
  });
  it("does nothing when switched off, without an address, or already sent this Friday", async () => {
    const mail = vi.fn(async () => undefined);
    expect(await runWeeklyTick(fakeDb({ settings: { enabled: false, to_address: "a@b.test", cc_address: null } }) as any, mail, fri10)).toBe(false);
    expect(await runWeeklyTick(fakeDb({ settings: { enabled: true, to_address: null, cc_address: null } }) as any, mail, fri10)).toBe(false);
    expect(await runWeeklyTick(fakeDb({ settings: { enabled: true, to_address: "a@b.test", cc_address: null }, sentThisWeek: true }) as any, mail, fri10)).toBe(false);
    expect(mail).not.toHaveBeenCalled();
  });
  it("starts the CSV with the registration statement", () => {
    expect(registerCsv(ROWS).split("\r\n")[0]).toContain("section 5.1");
  });
});

import { deliveryFor } from "../weekly";
describe("BI_SERVER_REGISTER_WEEKLY_v4 - sender and delivery", () => {
  it("sends from the first boreal.financial copy address, as one email", async () => {
    const db = fakeDb({ settings: { enabled: true, to_address: "craig@pgicover.test", cc_address: "todd.w@boreal.financial, andrew.p@boreal.financial" } });
    const mail = vi.fn(async (_m: any) => undefined);
    expect(await runWeeklyTick(db as any, mail, new Date("2026-12-25T16:00:00Z"))).toBe(true);
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0]![0]).toMatchObject({ to: "craig@pgicover.test", fromEmail: "todd.w@boreal.financial", cc: ["todd.w@boreal.financial", "andrew.p@boreal.financial"] });
  });
  it("reports each address's delivery, a bounce winning over delivered", async () => {
    const db = { query: vi.fn(async () => ({ rows: [
      { email: "craig@pgicover.test", event_type: "dropped", created_at: "2026-12-18T15:16:00Z", detail: JSON.stringify({ reason: "Bounced Address" }) },
      { email: "todd.w@boreal.financial", event_type: "delivered", created_at: "2026-12-18T15:16:00Z", detail: "{}" },
    ] })) };
    const [d] = await deliveryFor(db as any, [{ sent_at: "2026-12-18T15:15:48Z", to_address: "craig@pgicover.test", cc_address: "todd.w@boreal.financial, andrew.p@boreal.financial" }]);
    expect(d).toEqual([
      { email: "craig@pgicover.test", status: "dropped", at: "2026-12-18T15:16:00Z", reason: "Bounced Address" },
      { email: "todd.w@boreal.financial", status: "delivered", at: "2026-12-18T15:16:00Z", reason: null },
      { email: "andrew.p@boreal.financial", status: "no report", at: null, reason: null },
    ]);
  });
});
