// BI_SERVER_FIELD_REPS_v1 - outside reps: PIN sign-in, contacts, the information email, the 72-hour text.
// Runs in the integration job against the real database. Email, text and the CRM are stand-ins.
import { Pool } from "pg";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ emails: [] as any[], mirrors: [] as any[] }));
vi.hoisted(() => { process.env.BI_REP_AGREEMENT = "off"; }); // the agreement has its own tests (repAgreement.v1)
vi.mock("../../services/biSendgridService", () => ({ sendBiMarketingEmail: vi.fn(async (m: any) => { if (String(m.to).startsWith("bounce")) throw new Error("mail down"); sent.emails.push(m); }) }));
vi.mock("../../services/crmMirrorService", () => ({
  mirrorToContact: vi.fn(async (m: any) => { sent.mirrors.push(m); return { contact_id: null, created: true }; }),
  ensureCompany: vi.fn(async (name: string) => { sent.mirrors.push({ firm: name }); return null; }), // BI_SERVER_REP_FIRMS_v1
}));
vi.mock("../../services/smsService", () => ({ sendOutreachSms: vi.fn(async () => ({})) }));

import { fieldPublicRouter, fieldStaffRouter, cardFields, contactStatus, creditLeadToRep } from "../../routes/biFieldRepRoutes";
import { cleanContact, followUpEmail, followUpSms, hashPin, pinMatches, readRepToken, runFollowUpSmsTick, signRepToken, smsWindowOpen, validRepCode } from "../../services/fieldReps";

describe("field reps: the parts that need no database", () => {
  it("a PIN only matches its own hash", () => {
    const h = hashPin("482913");
    expect(pinMatches("482913", h)).toBe(true);
    expect(pinMatches("482914", h)).toBe(false);
    expect(pinMatches("482913", "garbage")).toBe(false);
  });
  it("a rep token names the rep and nothing else passes", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(readRepToken(signRepToken(id))).toBe(id);
    expect(readRepToken("not-a-token")).toBeNull();
  });
  it("rep codes are short, lower case and safe to put in a link", () => {
    expect(validRepCode("AB12cd")).toBe("ab12cd");
    expect(validRepCode("../x")).toBeNull();
    expect(validRepCode("")).toBeNull();
  });
  it("a contact needs an email address or a mobile number", () => {
    expect(cleanContact({ full_name: "Pat Example" }).ok).toBe(false);
    expect(cleanContact({ email: "nope" }).ok).toBe(false);
    const c = cleanContact({ full_name: " Pat  Example ", email: "Pat@Example.com", phone: "(212) 555-0142" });
    expect(c.ok && c.value).toMatchObject({ full_name: "Pat Example", email: "pat@example.com", phone_e164: "+12125550142" });
  });
  it("the email says who passed the details on, links the page and the booking, and can be opted out of", () => {
    const rep = { id: "r", code: "ab12cd", full_name: "Sam Rep", company_name: null, email: null, phone_e164: null, active: true };
    const c = cleanContact({ full_name: "Pat Example", email: "pat@example.com" });
    const m = followUpEmail((c as any).value, rep, "tok_1234567890abcdef", "card");
    expect(m.text).toContain("Sam Rep passed your details");
    expect(m.text).toContain("/us?rep=ab12cd&c=tok_1234567890abcdef");
    expect(m.text).toContain("/book-pgi?rep=ab12cd");
    expect(m.text).toContain("unsubscribe");
    expect(m.html).toContain("/api/v1/field/o/tok_1234567890abcdef.gif");
    expect(followUpSms(rep, "tok_1234567890abcdef")).toContain("Reply STOP");
  });
  it("texts only go out on weekdays in US business hours", () => {
    expect(smsWindowOpen(new Date("2026-11-16T16:00:00Z"))).toBe(true);   // Monday 11am Eastern
    expect(smsWindowOpen(new Date("2026-11-16T03:00:00Z"))).toBe(false);  // Sunday night
    expect(smsWindowOpen(new Date("2026-11-14T16:00:00Z"))).toBe(false);  // Saturday
  });
  it("BI_FIELD_SMS=off stops the follow-up text without asking the database for anything", async () => {
    process.env.BI_FIELD_SMS = "off";
    const query = vi.fn();
    try { expect(await runFollowUpSmsTick({ query } as any, async () => undefined, new Date("2026-11-16T16:00:00Z"))).toEqual({ sent: 0, failed: 0, skipped: true }); }
    finally { delete process.env.BI_FIELD_SMS; }
    expect(query).not.toHaveBeenCalled();
  });
  it("a card reading keeps only what looks right", () => {
    expect(cardFields({ full_name: " Pat  Example ", email: "PAT@EXAMPLE.COM", phone: "212 555 0142", extra: "x" }))
      .toEqual({ full_name: "Pat Example", company_name: "", title: "", email: "pat@example.com", phone: "212 555 0142" });
    expect(cardFields({ email: "not an email", phone: "12" })).toMatchObject({ email: "", phone: "" });
    expect(cardFields(null)).toMatchObject({ full_name: "" });
  });
  it("the rep sees a plain status for each contact", () => {
    expect(contactStatus({ email: "a@b.co", email_sent_at: "x", email_opened_at: "y" })).toBe("Opened the information");
    expect(contactStatus({ email: "a@b.co", email_sent_at: "x", sms_due_at: "y" })).toContain("72 hours");
    expect(contactStatus({ email: null })).toBe("Not emailed by Boreal");
    expect(contactStatus({ email: "a@b.co" })).toBe("Not emailed by Boreal"); // BI_SERVER_REP_STAGES_v1
  });
});

const haveDb = !!process.env.DATABASE_URL;
(haveDb ? describe : describe.skip)("field reps against the database", () => {
  let pool: Pool;
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use("/api/v1/bi", (req, _res, next) => { (req as any).user = { id: null, role: "admin" }; next(); }, fieldStaffRouter);
  app.use("/api/v1", fieldPublicRouter);
  let rep: { id: string; code: string }, pin: string, token: string;
  const made: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const r = await request(app).post("/api/v1/bi/field-reps").send({ full_name: "Sam Rep", company_name: "Itest Brokers", email: "sam@itest.local", phone: "2125550100" });
    expect(r.status).toBe(201);
    rep = r.body.rep; pin = r.body.pin; made.push(rep.id);
    expect(pin).toMatch(/^\d{6}$/);
    expect(r.body.page_url).toContain(`/rep/${rep.code}`);
    token = (await request(app).post("/api/v1/field/login").send({ code: rep.code, pin })).body.token;
  });
  afterAll(async () => {
    for (const id of made) { await pool.query(`DELETE FROM bi_field_contacts WHERE rep_id = $1::uuid`, [id]); await pool.query(`DELETE FROM bi_field_reps WHERE id = $1::uuid`, [id]); }
    await pool.end();
  });
  beforeEach(() => { sent.emails.length = 0; sent.mirrors.length = 0; });
  const auth = () => ({ Authorization: `Bearer ${token}` });

  it("staff must give a name, and a bad email or phone is refused", async () => {
    expect((await request(app).post("/api/v1/bi/field-reps").send({})).status).toBe(400);
    expect((await request(app).post("/api/v1/bi/field-reps").send({ full_name: "X", email: "nope" })).status).toBe(400);
  });

  it("the wrong PIN is refused, five wrong PINs lock the page, and a new PIN from staff opens it again", async () => {
    const r2 = await request(app).post("/api/v1/bi/field-reps").send({ full_name: "Lock Rep" });
    made.push(r2.body.rep.id);
    const wrong = r2.body.pin === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) expect((await request(app).post("/api/v1/field/login").send({ code: r2.body.rep.code, pin: wrong })).status).toBe(401);
    expect((await request(app).post("/api/v1/field/login").send({ code: r2.body.rep.code, pin: r2.body.pin })).status).toBe(429);
    const fresh = await request(app).post(`/api/v1/bi/field-reps/${r2.body.rep.id}/pin`).send({});
    expect(fresh.body.pin).toMatch(/^\d{6}$/);
    expect((await request(app).post("/api/v1/field/login").send({ code: r2.body.rep.code, pin: fresh.body.pin })).status).toBe(200);
  });

  it("a rep who forgot the PIN is sent a new one by email and text; the old one stops working; asking again straight away sends nothing", async () => {
    const r3 = await request(app).post("/api/v1/bi/field-reps").send({ full_name: "Forgetful Rep", email: "forget@itest.local", phone: "2125550199" });
    made.push(r3.body.rep.id);
    const { sendOutreachSms } = await import("../../services/smsService");
    (sendOutreachSms as any).mockClear();
    const out = await request(app).post("/api/v1/field/pin-reset").send({ code: r3.body.rep.code });
    expect(out.body).toEqual({ ok: true, message: expect.stringContaining("a new PIN is on its way") });
    const mail = sent.emails.find((m) => m.to === "forget@itest.local")!;
    const pin = /new PIN is (\d{6})/.exec(mail.text)![1]!;
    expect(mail.text).toContain(`/rep/${r3.body.rep.code}`);
    expect((sendOutreachSms as any).mock.calls[0]).toEqual(["+12125550199", expect.stringContaining(pin)]);
    expect(JSON.stringify(out.body)).not.toContain(pin);
    expect((await request(app).post("/api/v1/field/login").send({ code: r3.body.rep.code, pin: r3.body.pin })).status).toBe(pin === r3.body.pin ? 200 : 401);
    expect((await request(app).post("/api/v1/field/login").send({ code: r3.body.rep.code, pin })).status).toBe(200);
    const before = sent.emails.length;
    await request(app).post("/api/v1/field/pin-reset").send({ code: r3.body.rep.code });
    expect(sent.emails.length).toBe(before);
    expect((await request(app).post("/api/v1/field/login").send({ code: r3.body.rep.code, pin })).status).toBe(200);
  });

  it("asking for a PIN for a code that is not a rep, or a rep with no email or mobile, gives the same reply and sends nothing", async () => {
    const bare = await request(app).post("/api/v1/bi/field-reps").send({ full_name: "No Contact Rep" });
    made.push(bare.body.rep.id);
    const before = sent.emails.length;
    for (const code of ["zzzzzz", "../x", bare.body.rep.code]) {
      const out = await request(app).post("/api/v1/field/pin-reset").send({ code });
      expect(out.body).toEqual({ ok: true, message: expect.stringContaining("a new PIN is on its way") });
    }
    expect(sent.emails.length).toBe(before);
    expect((await request(app).post("/api/v1/field/login").send({ code: bare.body.rep.code, pin: bare.body.pin })).status).toBe(200);
  });

  it("nothing on the rep's page works without signing in", async () => {
    expect((await request(app).get("/api/v1/field/me")).status).toBe(401);
    expect((await request(app).post("/api/v1/field/contacts").send({ email: "a@itest.local" })).status).toBe(401);
    expect((await request(app).post("/api/v1/field/scan").send({ image: "x" })).status).toBe(401);
  });

  it("a new contact is logged for the rep, tagged in the CRM, emailed once, and a text is lined up for 72 hours later", async () => {
    const body = { full_name: "Pat Example", company_name: "First Itest Bank", email: "pat@itest.local", phone: "2125550142", source: "card", send_info: true };
    const a = await request(app).post("/api/v1/field/contacts").set(auth()).send(body);
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ created: true, emailed: true });
    expect(sent.emails).toHaveLength(1);
    expect(sent.emails[0].to).toBe("pat@itest.local");
    expect(sent.mirrors[0].extra_tags).toEqual(["us_lenders", "field_rep", `rep:${rep.code}`, "rep_managed"]);
    const row = (await pool.query(`SELECT source, sms_due_at, email_sent_at FROM bi_field_contacts WHERE id = $1::uuid`, [a.body.id])).rows[0];
    expect(row.source).toBe("card");
    expect(Math.round((new Date(row.sms_due_at).getTime() - new Date(row.email_sent_at).getTime()) / 3600_000)).toBe(72);

    const again = await request(app).post("/api/v1/field/contacts").set(auth()).send(body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: a.body.id, created: false, emailed: false });
    expect(sent.emails).toHaveLength(1);

    const me = await request(app).get("/api/v1/field/me").set(auth());
    expect(me.body.links.share).toContain(`/us?rep=${rep.code}`);
    expect(me.body.contacts.find((c: any) => c.id === a.body.id).status).toContain("72 hours");
  });

  it("an unopened email is followed by one text; an opened one is not", async () => {
    const quiet = await request(app).post("/api/v1/field/contacts").set(auth()).send({ full_name: "Quiet One", email: "quiet@itest.local", phone: "2125550143", send_info: true });
    const reader = await request(app).post("/api/v1/field/contacts").set(auth()).send({ full_name: "Reader One", email: "reader@itest.local", phone: "2125550144", send_info: true });
    const tok = (await pool.query(`SELECT track_token FROM bi_field_contacts WHERE id = $1::uuid`, [reader.body.id])).rows[0].track_token;
    const gif = await request(app).get(`/api/v1/field/o/${tok}.gif`);
    expect(gif.status).toBe(200);
    expect(gif.headers["content-type"]).toContain("image/gif");
    await pool.query(`UPDATE bi_field_contacts SET sms_due_at = now() - interval '1 hour' WHERE rep_id = $1::uuid AND sms_due_at IS NOT NULL`, [rep.id]);

    const texts: Array<{ to: string; body: string }> = [];
    const monday = new Date(Date.now() + 8 * 24 * 3600_000); monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7)); monday.setUTCHours(16, 0, 0, 0);
    const closed = await runFollowUpSmsTick(pool as any, async (to, b) => { texts.push({ to, body: b }); }, new Date("2026-11-14T16:00:00Z"));
    expect(closed.skipped).toBe(true);
    const out = await runFollowUpSmsTick(pool as any, async (to, b) => { texts.push({ to, body: b }); }, monday);
    const mine = texts.filter((t) => ["+12125550142", "+12125550143", "+12125550144"].includes(t.to));
    expect(mine.map((t) => t.to).sort()).toEqual(["+12125550142", "+12125550143"]);
    expect(mine[0]!.body).toContain(`rep=${rep.code}`);
    expect(out.sent).toBeGreaterThanOrEqual(2);
    texts.length = 0;
    await runFollowUpSmsTick(pool as any, async (to, b) => { texts.push({ to, body: b }); }, monday);
    expect(texts.filter((t) => t.to === "+12125550143")).toHaveLength(0);
    const me = await request(app).get("/api/v1/field/me").set(auth());
    expect(me.body.contacts.find((c: any) => c.id === reader.body.id).status).toBe("Opened the information");
    expect(me.body.contacts.find((c: any) => c.id === quiet.body.id).status).toBe("Emailed, then texted");
  });

  it("a contact with only a mobile number is saved without an email, and a failed email is shown as such", async () => {
    const p = await request(app).post("/api/v1/field/contacts").set(auth()).send({ full_name: "Phone Only", phone: "2125550150" });
    expect(p.body).toMatchObject({ created: true, emailed: false });
    const b = await request(app).post("/api/v1/field/contacts").set(auth()).send({ email: "bounce@itest.local", send_info: true });
    expect(b.body.emailed).toBe(false);
    const me = await request(app).get("/api/v1/field/me").set(auth());
    expect(me.body.contacts.find((c: any) => c.id === b.body.id).status).toContain("could not be sent");
    expect((await request(app).post("/api/v1/field/contacts").set(auth()).send({ full_name: "Nobody" })).status).toBe(400);
  });

  it("a lead from the rep's QR code is credited to the rep, with no text lined up", async () => {
    await creditLeadToRep(rep.code.toUpperCase(), { name: "qr@itest.local", email: "qr@itest.local", phone: "2125550160" });
    await creditLeadToRep("zzzzzz", { email: "nobody@itest.local" });
    const rows = (await pool.query(`SELECT source, full_name, sms_due_at FROM bi_field_contacts WHERE rep_id = $1::uuid AND email = 'qr@itest.local'`, [rep.id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "qr", full_name: null, sms_due_at: null });
    expect((await request(app).get(`/api/v1/field/rep/${rep.code}`)).body.ok).toBe(true);
    expect((await request(app).get(`/api/v1/field/rep/zzzzzz`)).body.ok).toBe(false);
  });

  it("a broker is sent to the broker page, by email and by text; a lender to the lender page", async () => {
    const b = await request(app).post("/api/v1/field/contacts").set(auth()).send({ full_name: "Bo Broker", email: "bo@itest.local", phone: "2125550170", audience: "broker", send_info: true });
    expect(b.body.emailed).toBe(true);
    const mail = sent.emails[sent.emails.length - 1];
    expect(mail.text).toContain("/us-brokers?rep=" + rep.code);
    expect(mail.text).toContain("commercial loan brokers");
    await request(app).post("/api/v1/field/contacts").set(auth()).send({ email: "len@itest.local", audience: "lender", send_info: true });
    expect(sent.emails[sent.emails.length - 1].text).toContain("/us-lenders?rep=" + rep.code);
    await request(app).post("/api/v1/field/contacts").set(auth()).send({ email: "odd@itest.local", audience: "martian" });
    expect((await pool.query(`SELECT audience FROM bi_field_contacts WHERE email = 'odd@itest.local'`)).rows[0].audience).toBeNull();
    await creditLeadToRep(rep.code, { email: "qrb@itest.local", audience: "broker" });
    expect((await pool.query(`SELECT audience FROM bi_field_contacts WHERE email = 'qrb@itest.local'`)).rows[0].audience).toBe("broker");
    expect(followUpSms({ code: "ab12cd", full_name: "Sam Rep" } as any, "tok_1234567890abcdef", "broker")).toContain("/us-brokers?rep=ab12cd");
    const me = await request(app).get("/api/v1/field/me").set(auth());
    expect(me.body.links.share_broker).toContain("/us-brokers?rep=" + rep.code);
    expect(me.body.links.share_lender).toContain("/us-lenders?rep=" + rep.code);
    expect(me.body.contacts.find((c: any) => c.email === "bo@itest.local").audience).toBe("broker");
  });

  // BI_SERVER_REP_STAGES_v1 (Todd 2026-12-13) - Tony does his own outreach: Boreal sends nothing unless he asks.
  it("a rep's contact gets nothing from Boreal, starts at Contacted, and the rep can move it along or send the information", async () => {
    const t = await request(app).post("/api/v1/field/contacts").set(auth()).send({ full_name: "Tia Lender", company_name: "Itest SBA Bank", email: "tia@itest.local", audience: "lender" });
    expect(t.body).toMatchObject({ created: true, emailed: false });
    expect(sent.emails).toHaveLength(0);
    expect(sent.mirrors[0].extra_tags).toContain("rep_managed");
    let me = await request(app).get("/api/v1/field/me").set(auth());
    const row = me.body.contacts.find((c: any) => c.id === t.body.id);
    expect(row).toMatchObject({ rep_stage: "contacted", rep_stage_label: "Contacted", status: "Not emailed by Boreal" });
    expect(me.body.stages.map((x: any) => x.key)).toEqual(["contacted", "following_up", "meeting_booked", "meeting_held", "intake_sent", "signed_up", "not_interested"]);

    const moved = await request(app).patch(`/api/v1/field/contacts/${t.body.id}`).set(auth()).send({ stage: "meeting_booked", note: "Teams call Thursday" });
    expect(moved.body).toMatchObject({ ok: true, stage: "meeting_booked", label: "Meeting booked" });
    expect((await request(app).patch(`/api/v1/field/contacts/${t.body.id}`).set(auth()).send({ stage: "won" })).status).toBe(400);
    expect((await request(app).patch(`/api/v1/field/contacts/00000000-0000-0000-0000-000000000000`).set(auth()).send({ stage: "contacted" })).status).toBe(404);
    const hist = (await pool.query(`SELECT stage, note FROM bi_field_contact_stages WHERE field_contact_id = $1::uuid ORDER BY at`, [t.body.id])).rows;
    expect(hist.map((h) => h.stage)).toEqual(["contacted", "meeting_booked"]);
    expect(hist[1].note).toBe("Teams call Thursday");

    const info = await request(app).post(`/api/v1/field/contacts/${t.body.id}/send-info`).set(auth()).send({});
    expect(info.body).toMatchObject({ ok: true, result: "sent" });
    expect(sent.emails).toHaveLength(1);
    expect(sent.emails[0].to).toBe("tia@itest.local");
    expect((await request(app).post(`/api/v1/field/contacts/${t.body.id}/send-info`).set(auth()).send({})).body.result).toBe("already");
    expect(sent.emails).toHaveLength(1);
    me = await request(app).get("/api/v1/field/me").set(auth());
    expect(me.body.contacts.find((c: any) => c.id === t.body.id).rep_stage_label).toBe("Meeting booked");
  });

  // BI_SERVER_REP_CODE_LOGIN_v1 (Todd 2026-12-13) - no PIN: mobile number or email, then a 6-digit code.
  it("a rep signs in with their mobile number or email and the code we send", async () => {
    const asked = await request(app).post("/api/v1/field/code").send({ who: "(212) 555-0100" });
    expect(asked.body).toMatchObject({ ok: true });
    const mail = sent.emails.find((m) => m.to === "sam@itest.local");
    const code = /(\d{6})/.exec(mail.subject)![1]!;
    expect((await request(app).post("/api/v1/field/code/verify").send({ who: "2125550100", code: code === "000000" ? "111111" : "000000" })).status).toBe(401);
    const ok = await request(app).post("/api/v1/field/code/verify").send({ who: "2125550100", code });
    expect(ok.body.rep.code).toBe(rep.code);
    expect(readRepToken(ok.body.token)).toBe(rep.id);
    expect((await request(app).post("/api/v1/field/code/verify").send({ who: "2125550100", code })).status).toBe(401); // used once
    const nobody = await request(app).post("/api/v1/field/code").send({ who: "nobody@itest.local" });
    expect(nobody.body.message).toBe(asked.body.message); // the same reply either way
    await pool.query(`UPDATE bi_field_reps SET login_code_sent_at = NULL WHERE id = $1::uuid`, [rep.id]);
    sent.emails.length = 0;
    await request(app).post("/api/v1/field/code").send({ who: "SAM@itest.local" });
    const code2 = /(\d{6})/.exec(sent.emails.find((m) => m.to === "sam@itest.local").subject)![1]!;
    expect((await request(app).post("/api/v1/field/code/verify").send({ who: "sam@itest.local", code: code2 })).body.ok).toBe(true);
  });

  it("staff can add firms to a rep's list without a person, nothing is emailed, and a firm is not added twice", async () => {
    const a = await request(app).post(`/api/v1/bi/field-reps/${rep.id}/contacts`).send({ company_name: "Itest Capital Lending", audience: "lender" });
    expect(a.status).toBe(201);
    expect(a.body.emailed).toBe(false);
    expect(sent.mirrors).toEqual([{ firm: "Itest Capital Lending" }]); // BI_SERVER_REP_FIRMS_v1 - the firm, no CRM contact named after it
    const again = await request(app).post(`/api/v1/bi/field-reps/${rep.id}/contacts`).send({ company_name: "itest capital lending", audience: "lender" });
    expect(again.body).toMatchObject({ id: a.body.id, created: false });
    expect((await request(app).post(`/api/v1/bi/field-reps/${rep.id}/contacts`).send({ notes: "nothing" })).status).toBe(400);
    // A law firm is "other": saved, kept off the register.
    expect((await request(app).post(`/api/v1/bi/field-reps/${rep.id}/contacts`).send({ company_name: "Itest Law Group", audience: "other" })).status).toBe(201);
    const row = (await pool.query(`SELECT rep_stage FROM bi_field_contacts WHERE id = $1::uuid`, [a.body.id])).rows[0];
    expect(row.rep_stage).toBe("contacted");
    expect(sent.emails).toHaveLength(0);
    const link = await request(app).post(`/api/v1/bi/field-reps/${rep.id}/sign-in-link`).send({});
    expect(link.body).toMatchObject({ ok: true, sent: ["email", "text"] });
    expect(link.body.url).toMatch(/\/rep$/);
    // BI_SERVER_REP_VIEW_AS_v1 - staff open the rep's page as the rep.
    const view = await request(app).post(`/api/v1/bi/field-reps/${rep.id}/view-link`).send({});
    expect(view.body.url).toContain(`/rep/${rep.code}#t=`);
    const t = decodeURIComponent(view.body.url.split("#t=")[1]);
    expect(readRepToken(t)).toBe(rep.id);
    expect((await request(app).get("/api/v1/field/me").set({ Authorization: `Bearer ${t}` })).status).toBe(200);
  });

  it("staff see each rep's counts and contacts, and a switched-off rep can no longer sign in", async () => {
    const list = await request(app).get("/api/v1/bi/field-reps");
    const mine = list.body.reps.find((r: any) => r.id === rep.id);
    expect(mine.contacts).toBeGreaterThanOrEqual(4);
    expect(mine.opened).toBe(1);
    const contacts = await request(app).get(`/api/v1/bi/field-reps/${rep.id}/contacts`);
    expect(contacts.body.contacts.length).toBe(mine.contacts);
    await request(app).patch(`/api/v1/bi/field-reps/${rep.id}`).send({ active: false });
    expect((await request(app).get("/api/v1/field/me").set(auth())).status).toBe(401);
    expect((await request(app).post("/api/v1/field/login").send({ code: rep.code, pin })).status).toBe(401);
  });

  it("a card photo that is not a photo is refused", async () => {
    await request(app).patch(`/api/v1/bi/field-reps/${rep.id}`).send({ active: true });
    expect((await request(app).post("/api/v1/field/scan").set(auth()).send({ image: "hello" })).status).toBe(400);
  });
});
