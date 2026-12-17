// BI_SERVER_PGI_REGISTER_v1 against a real Postgres: who goes on the register, the read-only link, and the partner intake.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { pool } from "../../db";
import { requireAuth } from "../../platform/auth";
import { pgiRegisterPublicRouter, pgiRegisterStaffRouter } from "../biPgiRegisterRoutes";
import { resetDb, seedCompany, seedContact } from "../../test-support/integrationDb";
import { intakeToken } from "../../services/pgiRegister/register";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/bi", pgiRegisterPublicRouter);
  app.use("/api/v1/bi", requireAuth, pgiRegisterStaffRouter);
  return app;
}
const admin = () => jwt.sign({ staffUserId: "staff-reg", role: "admin", email: "a@example.com" }, process.env.JWT_SECRET as string);
const tagLender = (id: string) => pool.query(`UPDATE bi_contacts SET tags = ARRAY['lender'] WHERE id = $1`, [id]);
const answers = (over: Record<string, unknown> = {}) => ({
  institution: { legal_name: "Prairie Lending", type: "State bank" },
  existing: { has_agreement: "no" },
  submitter: { name: "Sam Lee", email: "sam@prairie.test" },
  attest: true, consent: true, ...over,
});

describe.skipIf(!process.env.DATABASE_URL)("PGI register (real DB)", () => {
  beforeEach(async () => {
    await resetDb();
    await pool.query(`TRUNCATE bi_pgi_register, bi_partner_intakes, bi_pgi_report_links, bi_engagement, bi_engagement_events CASCADE`);
  });
  afterAll(async () => {
    await pool.query(`TRUNCATE bi_pgi_register, bi_partner_intakes, bi_pgi_report_links, bi_engagement, bi_engagement_events CASCADE`);
    await pool.end();
  });

  it("registers a lender firm on its first real engagement, not on an email alone, and keeps the first date", async () => {
    const co = await seedCompany({ legal_name: "Prairie Lending" });
    const quiet = await seedCompany({ legal_name: "Quiet Bank" });
    const a = await seedContact(co.id, { full_name: "Sam Lee", email: "sam@prairie.test" });
    const b = await seedContact(quiet.id, { full_name: "Pat Kim", email: "pat@quiet.test" });
    await tagLender(a.id); await tagLender(b.id);
    const sent = new Date(Date.now() - 5 * 86_400_000), click = new Date(Date.now() - 4 * 86_400_000);
    await pool.query(`INSERT INTO bi_engagement (contact_id, stage, sent_at, opened_at, clicked_at) VALUES ($1, 'clicked', $2, $2, $3), ($4, 'opened', $2, $2, NULL)`,
      [a.id, sent, click, b.id]);
    const app = makeApp();
    const r = await request(app).get("/api/v1/bi/pgi-register").set("Authorization", `Bearer ${admin()}`);
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(1);
    expect(r.body.rows[0]).toMatchObject({ company: "Prairie Lending", registered_reason: "clicked a link", stage: "Clicked" });
    expect(new Date(r.body.rows[0].registered_at).getTime()).toBe(click.getTime());
    expect(r.body.rows[0].first_emailed).toBe(sent.toISOString());
    // A later reply does not move the register date.
    await pool.query(`UPDATE bi_engagement SET replied_at = now() WHERE contact_id = $1`, [a.id]);
    const r2 = await request(app).get("/api/v1/bi/pgi-register").set("Authorization", `Bearer ${admin()}`);
    expect(new Date(r2.body.rows[0].registered_at).getTime()).toBe(click.getTime());
    expect(r2.body.rows[0].stage).toBe("Replied");
  });

  // BI_SERVER_REGISTER_LINKEDIN_v1
  it("registers only a verified LinkedIn reply, never acceptance, but not an imported connection who hasn't replied", async () => {
    const acc = await seedCompany({ legal_name: "Accept Bank" });
    const rep = await seedCompany({ legal_name: "Reply Lending" });
    const imp = await seedCompany({ legal_name: "Old Friend Bank" });
    const a = await seedContact(acc.id, { full_name: "Ann Accept" });
    const b = await seedContact(rep.id, { full_name: "Ben Reply" });
    const c = await seedContact(imp.id, { full_name: "Cal Import" });
    await tagLender(a.id); await tagLender(b.id); await tagLender(c.id);
    const t1 = new Date(Date.now() - 3 * 86_400_000), t2 = new Date(Date.now() - 2 * 86_400_000);
    await pool.query(`UPDATE bi_contacts SET linkedin_status = 'connected', linkedin_status_at = $2 WHERE id = ANY($1::uuid[])`, [[a.id, c.id], t1]);
    await pool.query(`INSERT INTO bi_li_connections (user_id, contact_id) VALUES ('todd', $1)`, [c.id]);
    const seq = await pool.query(`INSERT INTO bi_li_sequences (name) VALUES ('t') RETURNING id`);
    await pool.query(`INSERT INTO bi_li_enrollments (sequence_id, contact_id, replied_at) VALUES ($1, $2, $3)`, [seq.rows[0].id, b.id, t2]);
    await pool.query(`INSERT INTO bi_li_enrollments(sequence_id,contact_id) VALUES ($1,$2)`,[seq.rows[0].id,a.id]);
    await pool.query(`UPDATE bi_li_enrollments SET assigned_to='todd' WHERE sequence_id=$1`,[seq.rows[0].id]);
    await pool.query(`INSERT INTO bi_li_actions(enrollment_id,sequence_id,contact_id,step,kind,outcome,done_by,substantive)
      SELECT id,sequence_id,contact_id,0,CASE WHEN contact_id=$2 THEN 'reply' ELSE 'accept' END,
        CASE WHEN contact_id=$2 THEN 'replied' ELSE 'accepted' END,'todd',contact_id=$2
      FROM bi_li_enrollments WHERE sequence_id=$1`,[seq.rows[0].id,b.id]);
    const r = await request(makeApp()).get("/api/v1/bi/pgi-register").set("Authorization", `Bearer ${admin()}`);
    expect(r.status).toBe(200);
    const by = Object.fromEntries(r.body.rows.map((x: any) => [x.company, x.registered_reason]));
    expect(by).toEqual({ "Reply Lending": "replied on LinkedIn" });
    await pool.query(`TRUNCATE bi_li_sequences, bi_li_connections CASCADE`);
  });

  it("shows the register on a private link until it is switched off", async () => {
    const app = makeApp();
    const made = await request(app).post("/api/v1/bi/pgi-register/links").set("Authorization", `Bearer ${admin()}`).send({ label: "PGI America" });
    expect(made.status).toBe(201);
    const k = new URL(made.body.url).searchParams.get("k")!;
    const view = await request(app).get(`/api/v1/bi/public/pgi-register?k=${k}`);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ ok: true, label: "PGI America", rows: [] });
    await request(app).post(`/api/v1/bi/pgi-register/links/${made.body.id}/revoke`).set("Authorization", `Bearer ${admin()}`);
    expect((await request(app).get(`/api/v1/bi/public/pgi-register?k=${k}`)).status).toBe(404);
    expect((await request(app).get(`/api/v1/bi/public/pgi-register?k=wrong-token-wrong-token-1234`)).status).toBe(404);
  });

  it("records the intake being opened and sent from a person's own link, and registers the firm", async () => {
    const co = await seedCompany({ legal_name: "Prairie Lending" });
    const a = await seedContact(co.id, { full_name: "Sam Lee", email: "sam@prairie.test" });
    const app = makeApp();
    const t = intakeToken(a.id);
    const open = await request(app).get(`/api/v1/bi/public/partner-intake?t=${t}`);
    expect(open.body.contact).toMatchObject({ name: "Sam Lee", company: "Prairie Lending" });
    expect((await request(app).get(`/api/v1/bi/public/partner-intake?t=${a.id}.forged`)).body.contact).toBeNull();
    const bad = await request(app).post("/api/v1/bi/public/partner-intake").send({ t, answers: answers({ attest: false }) });
    expect(bad.status).toBe(400);
    const ok = await request(app).post("/api/v1/bi/public/partner-intake").send({ t, answers: answers({ existing: { has_agreement: "yes", with: "Another Co", since: "2025" } }) });
    expect(ok.status).toBe(201);
    const row = (await pool.query(`SELECT * FROM bi_partner_intakes WHERE contact_id = $1`, [a.id])).rows[0];
    expect(row.opened_at).not.toBeNull();
    expect(row.submitted_at).not.toBeNull();
    expect(row.existing_agreement).toBe(true);
    expect(row.existing_agreement_with).toBe("Another Co");
    const reg = await request(app).get("/api/v1/bi/pgi-register").set("Authorization", `Bearer ${admin()}`);
    expect(reg.body.rows[0]).toMatchObject({ company: "Prairie Lending", registered_reason: "opened the partner intake", stage: "Intake sent", existing_agreement: true });
  });

  it("saves a broker intake without putting the brokerage on the register (BI_SERVER_BROKER_INTAKE_v1)", async () => {
    const co = await seedCompany({ legal_name: "Peak Brokers" });
    const a = await seedContact(co.id, { full_name: "Lee Ray", email: "lee@peak.test" });
    const app = makeApp();
    const t = intakeToken(a.id);
    await request(app).get(`/api/v1/bi/public/partner-intake?t=${t}`);
    const ok = await request(app).post("/api/v1/bi/public/partner-intake").send({ t, answers: answers({ kind: "broker", institution: { legal_name: "Peak Brokers", type: "Commercial loan broker" }, broker: { licensed: "no", deals_per_year: "40" } }) });
    expect(ok.status).toBe(201);
    const row = (await pool.query(`SELECT answers FROM bi_partner_intakes WHERE contact_id = $1`, [a.id])).rows[0];
    expect(row.answers.kind).toBe("broker");
    expect(row.answers.broker).toMatchObject({ licensed: "no", deals_per_year: "40" });
    const reg = await request(app).get("/api/v1/bi/pgi-register").set("Authorization", `Bearer ${admin()}`);
    expect(reg.body.rows).toHaveLength(0);
  });

  // BI_SERVER_REP_REGISTER_v1
  it("puts a lender a field rep met on the register in the rep's name, lists every rep contact, and hides the rep from PGI", async () => {
    await pool.query(`TRUNCATE bi_field_contacts, bi_field_reps CASCADE`);
    const rep = (await pool.query(`INSERT INTO bi_field_reps (code, full_name, pin_hash) VALUES ('tony01', 'Anthony Allen', 'x:y') RETURNING id::text`)).rows[0].id;
    const bank = await seedCompany({ legal_name: "Lone Star Bank" });
    const brk = await seedCompany({ legal_name: "Deal Brokers" });
    const a = await seedContact(bank.id, { full_name: "Jo Banker", email: "jo@lonestar.test" });
    const b = await seedContact(brk.id, { full_name: "Bo Broker", email: "bo@deal.test" });
    await pool.query(`UPDATE bi_contacts SET tags = ARRAY['broker'] WHERE id = $1`, [b.id]);
    await pool.query(
      `INSERT INTO bi_field_contacts (rep_id, full_name, email, source, track_token, audience, contact_id) VALUES
         ($1, 'Jo Banker', 'jo@lonestar.test', 'card', 'tok-aaaaaaaaaaaaaaaaaa', 'lender', $2),
         ($1, 'Bo Broker', 'bo@deal.test', 'manual', 'tok-bbbbbbbbbbbbbbbbbb', 'broker', $3),
         ($1, 'No Firm', 'nf@x.test', 'manual', 'tok-cccccccccccccccccc', 'lender', NULL)`, [rep, a.id, b.id]);
    const app = makeApp();
    const r = await request(app).get("/api/v1/bi/pgi-register").set("Authorization", `Bearer ${admin()}`);
    expect(r.body.rows).toHaveLength(1);
    expect(r.body.rows[0]).toMatchObject({ company: "Lone Star Bank", registered_reason: "introduced by Boreal's rep", rep_name: "Anthony Allen", stage: "Engaged" });
    expect(r.body.rep_contacts).toHaveLength(3);
    const jo = r.body.rep_contacts.find((x: any) => x.full_name === "Jo Banker");
    expect(jo).toMatchObject({ on_register: true, credited_to_rep: true, rep_name: "Anthony Allen" });
    expect(r.body.rep_contacts.find((x: any) => x.full_name === "Bo Broker").on_register).toBe(false);
    const link = await request(app).post("/api/v1/bi/pgi-register/links").set("Authorization", `Bearer ${admin()}`).send({ label: "PGI" });
    const k = new URL(link.body.url).searchParams.get("k");
    const pub = await request(app).get(`/api/v1/bi/public/pgi-register?k=${k}`);
    expect(pub.body.rows[0].company).toBe("Lone Star Bank");
    expect(pub.body.rows[0].rep_name).toBeUndefined();
    expect(pub.body.rows[0].rep_id).toBeUndefined();
    // BI_SERVER_REP_STAGES_v1 - the rep's stage is what PGI sees as the firm's progress.
    await pool.query(`UPDATE bi_field_contacts SET rep_stage = 'meeting_held' WHERE email = 'jo@lonestar.test'`);
    const pub2 = await request(app).get(`/api/v1/bi/public/pgi-register?k=${k}`);
    expect(pub2.body.rows[0].stage).toBe("Meeting held");
    expect(JSON.stringify(pub2.body)).not.toContain("Anthony");
    const staff = await request(app).get("/api/v1/bi/pgi-register").set("Authorization", `Bearer ${admin()}`);
    expect(staff.body.rep_contacts.find((x: any) => x.full_name === "Jo Banker")).toMatchObject({ stage: "Meeting held", rep_stage: "meeting_held" });
  });
});
