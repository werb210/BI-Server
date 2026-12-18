import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { pool } from "../../db";
import { resetDb, seedCompany, seedContact } from "../../test-support/integrationDb";
import { controlOutreach } from "../../services/fieldReps";
import { campaignLink, recordVisit, receiveNotice, transaction } from "../../services/acquisition/events";
import { templateHash } from "../../services/acquisition/policy";
import { syncRegister, reconciliation, registerReport } from "../../services/pgiRegister/register";
import { runWeeklyTick } from "../../services/pgiRegister/weekly";
import { acquisitionService, acquisitionStaff } from "../../routes/biPgiAcquisition";
import { acquisitionTick, drainOne, evaluate, queueGraph } from "../../workers/pgiAcquisition";
import { sendDue } from "../../workers/flowWorker";
import { recordEvent } from "../../services/engagement/engagement";
import { digitalTask } from "../../workers/marketingWorker";

describe.skipIf(!process.env.DATABASE_URL)("PGI acquisition on synthetic firms", () => {
  const rows = async (sql: string, args: any[] = []) => (await pool.query(sql, args)).rows;
  let companyId: string, contactId: string, flow: any;
  const reset = async () => {
    await resetDb();
    await pool.query(`TRUNCATE bi_pgi_evidence,bi_pgi_register,bi_pgi_tokens,bi_pgi_enrichment,bi_pgi_outbox,bi_pgi_artifacts,
  bi_pgi_register_weekly,bi_pgi_register_sends,bi_flows,bi_engagement,bi_li_sequences,bi_field_reps,bi_suppressions CASCADE`);
  };
  beforeEach(async () => {
    await reset();
    companyId = (await seedCompany({ legal_name: "Synthetic Bank" })).id;
    contactId = (await seedContact(companyId, { email: "test@bank.test" })).id;
    await rows(
      `UPDATE bi_contacts SET tags='{bank}',country='US',email_status='verified',marketing_consent_basis='express',
    marketing_consent_at=now(),custom_fields='{"pgi_consent":{"email":true,"linkedin":true,"enrich":true}}' WHERE id=$1`,
      [contactId],
    );
    flow = (
      await rows(`INSERT INTO bi_flows(name,audience,market,status,emails,reply_to,booking_url)
    VALUES ('PGI','lender','US','active','{"e1":{"subject":"PGI information","body":"Book {{booking_link}}"}}',
      'owner@bi.test','https://www.boreal.financial/book-pgi') RETURNING *,id flow_id`)
    )[0];
    vi.stubEnv("PGI_JURISDICTIONS", "US");
    vi.stubEnv("PGI_APPROVED_FLOWS", flow.id + "@" + templateHash(flow));
    vi.stubEnv("PGI_ACQUISITION_ENABLED", "true");
    vi.stubEnv("PGI_DRY_RUN", "false");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await reset();
    await pool.end();
  });
  async function notice() {
    const enrollmentId = (
      await rows(
        `INSERT INTO bi_flow_members(flow_id,contact_id,email,status,first_sent_at,sent_keys)
  VALUES ($1,$2,'test@bank.test','active',now()-interval '1 hour','{e1}') RETURNING id`,
        [flow.id, contactId],
      )
    )[0].id;
    return {
      enrollmentId,
      contactId,
      companyId,
      account: "owner@bi.test",
      channel: "email" as const,
      kind: "replied" as const,
      messageId: "e1",
      externalId: randomUUID(),
      occurredAt: new Date().toISOString(),
      identityVerified: true,
      mailboxAuthorized: true as const,
      sourceVerified: true as const,
      substantive: true,
      confidence: 1,
      automated: false,
      bot: false,
      forwarded: false,
    };
  }
  it("delivers approved templates with the booking link once, with no phone prompt", async () => {
    vi.stubEnv("PGI_DRY_RUN", "true");
    expect((await acquisitionTick(pool))[0].path).toBe("email");
    expect(await rows("SELECT FROM bi_pgi_outbox")).toHaveLength(0);
    vi.stubEnv("PGI_DRY_RUN", "false");
    await Promise.all([acquisitionTick(pool), acquisitionTick(pool)]);
    expect(await rows("SELECT FROM bi_flow_members")).toHaveLength(1);
    const send = vi.fn(),
      task = vi.fn();
    await rows("UPDATE bi_flow_members SET status='active',next_key='e1',next_at='2025-01-01'");
    const now = new Date("2026-06-01T17:00:00Z");
    await sendDue(pool, { send, task }, now);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].html).toContain(flow.booking_url);
    expect(task).not.toHaveBeenCalled();
    expect(digitalTask("Call now", "Dial the number").join(" ")).not.toMatch(/call|dial/i);
  });
  it("deduplicates concurrent substantive replies, preserves the original and routes to a human", async () => {
    const n = await notice();
    expect(await receiveNotice(pool, { ...n, account: "someone@bi.test" })).toBe("unmatched");
    expect(await receiveNotice(pool, { ...n, companyId: randomUUID() })).toBe("unmatched");
    expect(await receiveNotice(pool, { ...n, confidence: 0.4, externalId: "review" })).toBe("review");
    expect(await receiveNotice(pool, { ...n, automated: true, externalId: "auto" })).toBe("review");
    expect(await registerReport(pool)).toHaveLength(0);
    const pair = await Promise.all([receiveNotice(pool, n), receiveNotice(pool, n)]);
    expect(pair.sort()).toEqual(["duplicate", "recorded"]);
    expect(await registerReport(pool)).toMatchObject([
      { registered_reason: "replied", stage: "Replied", evidence: { source: "bf-server" } },
    ]);
    expect(await rows("SELECT FROM bi_pgi_outbox WHERE channel='human'")).toHaveLength(1);
    expect(await rows("SELECT status FROM bi_flow_members")).toEqual([{ status: "stopped" }]);
    await expect(rows("UPDATE bi_pgi_evidence SET qualifying=false")).rejects.toThrow(/append only/);
  });
  it("stops on opt-out and booking and never registers the opt-out", async () => {
    const n = await notice();
    await receiveNotice(pool, { ...n, kind: "opt_out" });
    await syncRegister(pool);
    expect(await registerReport(pool)).toHaveLength(0);
    expect((await rows("SELECT bi_pgi_blocked($1,'linkedin') reason", [contactId]))[0].reason).toBeTruthy();
    const second = await seedContact(companyId, { email: "second@bank.test" });
    await recordEvent(pool, { kind: "booked", contactId: second.id });
    expect((await rows("SELECT bi_pgi_blocked($1,'email') reason", [second.id]))[0].reason).toBe("engaged_or_stopped");
  });
  it("retains frozen acceptance-only firms while finding later evidence", async () => {
    const n = await notice();
    await rows(
      `INSERT INTO bi_pgi_register(company_id,registered_at,registered_reason)
    VALUES($1,'2025-01-01','accepted our LinkedIn invitation')`,
      [companyId],
    );
    await receiveNotice(pool, n);
    expect((await reconciliation(pool)).firms[0]).toMatchObject({ alternate_reason: "replied", confirmed_send: null });
    expect((await registerReport(pool))[0].registered_at).toMatch(/^2025-01-01/);
  });
  it("leaves rep ownership and credit with the introducing rep across handoff", async () => {
    const rep = (
      await rows("INSERT INTO bi_field_reps(code,full_name,pin_hash) VALUES ('tony','Tony','synthetic') RETURNING id")
    )[0].id;
    const field = (
      await rows(
        `INSERT INTO bi_field_contacts(rep_id,contact_id,source,track_token,audience)
    VALUES ($1,$2,'card','synthetic','lender') RETURNING id`,
        [rep, contactId],
      )
    )[0].id;
    expect((await acquisitionTick(pool))[0].reason).toBe("rep_managed");
    expect(await controlOutreach(pool, randomUUID(), field, "handoff")).toBe(false);
    expect(await controlOutreach(pool, rep, field, "handoff")).toBe(true);
    await acquisitionTick(pool);
    expect(await rows("SELECT FROM bi_flow_members")).toHaveLength(1);
    expect((await registerReport(pool))[0].rep_id).toBe(rep);
  });
  it("delegates manual work to a single staff member and respects rep take-back", async () => {
    const [field] = await rows(
      `WITH rep AS (INSERT INTO bi_field_reps(code,full_name,pin_hash) VALUES('rep','Tony','synthetic') RETURNING id)
      INSERT INTO bi_field_contacts(rep_id,contact_id,source,track_token,audience)
       SELECT id,$1,'card','card-token','lender' FROM rep RETURNING id,rep_id`,
      [contactId],
    );
    await rows("UPDATE bi_contacts SET email=NULL WHERE id=$1", [contactId]);
    await controlOutreach(pool, field.rep_id, field.id, "handoff");
    await acquisitionTick(pool);
    const [job] = await rows("SELECT id FROM bi_pgi_outbox WHERE state='manual' AND rep_id IS NULL");
    const app = express();
    app.use((req, res, next) => {
      req.user = { staffUserId: req.header("actor"), role: "staff" };
      next();
    });
    app.use(acquisitionStaff);
    const act = (actor: string, op: string) => request(app).post(`/queue/${job.id}/${op}`).set("actor", actor);
    const results = await Promise.all([act("staff1", "claim"), act("staff2", "claim")]);
    expect(results.map((x) => x.status).sort()).toEqual([204, 404]);
    const winner = results[0].status === 204 ? "staff1" : "staff2";
    await acquisitionTick(pool);
    await act(winner, "claim").expect(204);
    await controlOutreach(pool, field.rep_id, field.id, "rep");
    await act(winner, "claim").expect(409);
    expect((await registerReport(pool))[0].rep_id).toBe(field.rep_id);
  });
  it("keeps bounces on permitted manual LinkedIn and respects the lookup budget", async () => {
    const n = await notice();
    await receiveNotice(pool, { ...n, kind: "bounce" });
    expect((await acquisitionTick(pool))[0].path).toBe("linkedin");
    expect(await rows("SELECT channel,state FROM bi_pgi_outbox")).toEqual([{ channel: "linkedin", state: "manual" }]);
  });
  it("caches a negative contracted lookup and falls back without another spend", async () => {
    vi.stubEnv("BI_SERVICE_JWT_SECRET", randomUUID());
    vi.stubEnv("BF_SERVER_URL", "https://bf.test");
    vi.stubEnv("PGI_DAILY_CENTS", "3");
    vi.stubEnv("PGI_LOOKUP_CENTS", "3");
    vi.stubEnv("PGI_CONTRACTED_PROVIDER", "approved");
    await rows("UPDATE bi_contacts SET email=NULL,email_status='unknown' WHERE id=$1", [contactId]);
    const lookup = vi.fn(async () => ({ provider: "approved", verifiedBusiness: false, email: null, costCents: 3 }));
    await transaction(pool, (db) => evaluate(db, false, lookup));
    await drainOne(pool, lookup);
    expect(await rows("SELECT result FROM bi_pgi_enrichment")).toEqual([{ result: "unavailable" }]);
    expect((await acquisitionTick(pool))[0].path).toBe("linkedin");
    expect(lookup).toHaveBeenCalledTimes(1);
  });
  it("does not attribute anonymous, forwarded, private, prefetch, revoked or bot journeys", async () => {
    const page = "https://www.boreal.insure/us-lenders";
    const link = await campaignLink(pool, contactId, flow.id, page);
    expect(link.url).not.toContain(contactId);
    const [token] = await rows(
      "SELECT expires_at - interval '30 days' AS issued_at FROM bi_pgi_tokens WHERE digest=$1",
      [link.digest],
    );
    const v = {
      token: new URL(link.url).searchParams.get("pgi")!,
      occurredAt: token.issued_at.toISOString(),
      page,
      consent: true,
      bot: false,
      forwarded: false,
      prefetch: false,
      identityVerified: true,
      externalId: randomUUID(),
    };
    for (const bad of [
      { occurredAt: new Date(token.issued_at.getTime() - 1).toISOString() },
      { consent: false },
      { identityVerified: false },
      { bot: true },
      { prefetch: true },
      { forwarded: true },
      { page: "https://www.boreal.insure/pgi-register" },
    ])
      expect(await recordVisit(pool, { ...v, ...bad })).toBe("anonymous");
    expect(await recordVisit(pool, v)).toBe("recorded");
    await rows("UPDATE bi_pgi_tokens SET revoked_at=now()");
    expect(await recordVisit(pool, v)).toBe("anonymous");
    await syncRegister(pool);
    expect(await registerReport(pool)).toHaveLength(0);
  });
  it("pins the service identity, BI silo and exact scope", async () => {
    const app = express();
    app.use(express.json());
    app.use(acquisitionService);
    const key = randomUUID();
    vi.stubEnv("BI_SERVICE_JWT_SECRET", key);
    vi.stubEnv("PGI_EVENTS_ENABLED", "true");
    const n = await notice();
    const post = (scope: string, silo: string) =>
      request(app)
        .post("/notification")
        .set("X-Silo", silo)
        .set(
          "Authorization",
          "Bearer " +
            jwt.sign({ kind: "service", source: "bf-server", silo, scope }, key, {
              audience: "bi-server",
              issuer: "bf-server",
              expiresIn: 60,
            }),
        )
        .send(n);
    await request(app).post("/notification").send(n).expect(401);
    await post("bi:pgi:notify", "BF").expect(403);
    await post("bi:pgi:visit", "BI").expect(403);
    await post("bi:pgi:notify", "BI").expect(200);
  });
  it("advances only an approved assigned graph email node through the flow transport", async () => {
    const g = (
      await rows(`INSERT INTO bi_li_sequences(name,status,created_by,graph)
   VALUES('test','active','owner','{"start":"email","nodes":{"email":{"kind":"email","subject":"Approved","text":"Hello {name}","next":"end"},"end":{"kind":"end"}}}') RETURNING *`)
    )[0];
    vi.stubEnv("PGI_APPROVED_GRAPHS", g.id + "@" + createHash("sha256").update(JSON.stringify(g.graph)).digest("hex"));
    await rows(
      "INSERT INTO bi_li_enrollments(sequence_id,contact_id,assigned_to,node_id) VALUES ($1,$2,'owner','email')",
      [g.id, contactId],
    );
    await transaction(pool, queueGraph);
    const send = vi.fn(async () => {});
    const when = new Date("2026-06-01T17:00Z");
    await Promise.all([drainOne(pool, undefined, send, when), drainOne(pool, undefined, send, when)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await rows("SELECT state FROM bi_pgi_outbox")).toEqual([{ state: "done" }]);
    expect(await rows("SELECT status FROM bi_li_enrollments")).toEqual([{ status: "done" }]);
  });
  it("parks a failing integration after four attempts and respects pause", async () => {
    vi.stubEnv("BI_SERVICE_JWT_SECRET", randomUUID());
    vi.stubEnv("BF_SERVER_URL", "https://bf.test");
    vi.stubEnv("PGI_BF_AD_AUDIENCE", "approved");
    await rows(`UPDATE bi_contacts SET custom_fields='{"pgi_consent":{"ads":true}}' WHERE id=$1`, [contactId]);
    const request = vi.fn(async () => {
      throw Error("offline");
    });
    await transaction(pool, (db) => evaluate(db, false, request));
    vi.stubEnv("PGI_PAUSED", "true");
    expect(await drainOne(pool, request)).toBe(false);
    vi.stubEnv("PGI_PAUSED", "false");
    for (let i = 0; i < 5; i++) {
      await rows("UPDATE bi_pgi_outbox SET due_at=now()");
      await drainOne(pool, request);
    }
    expect(request).toHaveBeenCalledTimes(4);
    expect(await rows("SELECT state FROM bi_pgi_outbox")).toEqual([{ state: "dead" }]);
  });
  it("records imports and QR scans without qualification, including a replay", async () => {
    await rows("INSERT INTO bi_li_connections(user_id,contact_id) VALUES('owner',$1)", [contactId]);
    await rows("UPDATE bi_contacts SET linkedin_status='connected',linkedin_status_at=now() WHERE id=$1", [contactId]);
    await rows(
      `WITH rep AS (INSERT INTO bi_field_reps(code,full_name,pin_hash) VALUES('rep','rep','test') RETURNING id)
   INSERT INTO bi_field_contacts(rep_id,contact_id,source,track_token,audience) SELECT id,$1,'qr','qr-token','lender' FROM rep`,
      [contactId],
    );
    await acquisitionTick(pool);
    await acquisitionTick(pool);
    expect(await registerReport(pool)).toHaveLength(0);
    expect(await rows("SELECT FROM bi_pgi_evidence WHERE channel='linkedin' AND NOT qualifying")).toHaveLength(2);
    expect(await rows("SELECT FROM bi_contact_activity WHERE contact_id=$1", [contactId])).toHaveLength(2);
  });
  it("claims one Friday artifact before transmission and never assumes receipt", async () => {
    await rows("INSERT INTO bi_pgi_register_weekly(enabled,to_address) VALUES(true,'carrier@example.test')");
    const now = new Date("2026-12-18T17:00Z"),
      mail = vi.fn(async () => undefined);
    await Promise.all([runWeeklyTick(pool, mail, now), runWeeklyTick(pool, mail, now)]);
    expect(mail).toHaveBeenCalledTimes(1);
    const [a] = await rows("SELECT * FROM bi_pgi_artifacts");
    expect(createHash("sha256").update(a.workbook).digest("hex")).toBe(a.sha256);
    expect(await rows("SELECT state,received_at FROM bi_pgi_deliveries")).toEqual([
      { state: "accepted", received_at: null },
    ]);
  });
});
