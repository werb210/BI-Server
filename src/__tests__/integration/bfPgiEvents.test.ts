import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import { pool } from "../../db";
import { resetDb, seedCompany, seedContact } from "../../test-support/integrationDb";
import { pullBfEvents } from "../../workers/bfPgiEvents";
import { reviewBf } from "../../services/acquisition/bfEvents";
import { registerReport, syncRegister } from "../../services/pgiRegister/register";
import { bfCapabilities, canUse } from "../../services/acquisition/providers";
import { acquisitionStaff } from "../../routes/biPgiAcquisition";
import express from "express";
import request from "supertest";

const email = "lead@bank.test";
const account = "urn:li:person:staff";
const secret = randomUUID();
const time = (ms = 0) => new Date(Date.now() + ms).toISOString();
function page() {
  return {
    id: randomUUID(),
    lease: randomUUID(),
    lease_until: time(120000),
    source: "pgi_page",
    silo: "BI",
    account: "pgi",
    external_id: randomUUID(),
    revision: "created",
    kind: "created",
    received_at: time(),
    occurred_at: time(-10000),
    resolution: null,
    evidence: {
      name: "Test",
      email,
      start: time(86400000),
      meeting: "teams",
      duration: 30,
      company: "Synthetic Bank",
    },
  };
}
function transport(events: unknown[], ack = 204) {
  return vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    if (String(input).endsWith("/claim")) return Response.json({ events });
    return new Response(null, { status: ack });
  });
}
const rows = async (sql: string, args: any[] = []) => (await pool.query(sql, args)).rows;
async function reset() {
  await resetDb();
  await rows(
    "TRUNCATE bi_pgi_bf_events,bi_pgi_outbox,bi_pgi_register,bi_pgi_evidence,bi_field_reps,bi_engagement,bi_suppressions,bi_engagement_events CASCADE",
  );
}
describe.skipIf(!process.env.DATABASE_URL)("BF shared services v1", () => {
  let contact: string;
  beforeEach(async () => {
    await reset();
    const firm = await seedCompany({ legal_name: "Synthetic Bank" });
    contact = (await seedContact(firm.id, { email })).id;
    await rows("UPDATE bi_contacts SET tags='{bank}' WHERE id=$1", [contact]);
    vi.stubEnv("BF_SERVER_URL", "https://bf.test");
    vi.stubEnv("PGI_BF_CONSUMER_ENABLED", "true");
    vi.stubEnv("PGI_EVENTS_JWT_SECRET", secret);
    vi.stubEnv("PGI_BOOKINGS_ORGANIZER", "book@bf.test");
    vi.stubEnv("PGI_MAIL_ACCOUNTS_BI", account);
    vi.stubEnv("PGI_AD_ACCOUNT_ID", "12");
    vi.stubEnv("PGI_FORM_IDS", "22");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await reset();
    await pool.end();
  });
  it("pins the dedicated credential, origin, BI claims and POST lease body", async () => {
    const e = page(),
      send = transport([e]);
    vi.stubEnv("PGI_PAUSED", "true");
    await pullBfEvents(pool, send);
    expect(send).not.toHaveBeenCalled();
    vi.stubEnv("PGI_PAUSED", "false");
    vi.stubEnv("BI_SERVICE_JWT_SECRET", secret);
    await expect(pullBfEvents(pool, send)).rejects.toThrow("invalid_events_secret");
    vi.stubEnv("BI_SERVICE_JWT_SECRET", randomUUID());
    vi.stubEnv("BF_SERVER_URL", "http://bf.test");
    await expect(pullBfEvents(pool, send)).rejects.toThrow("invalid_bf_origin");
    vi.stubEnv("BF_SERVER_URL", "https://bf.test");
    expect((await pullBfEvents(pool, send)).acknowledged).toBe(1);
    for (const [i, [url, init]] of send.mock.calls.entries()) {
      expect(String(url)).toBe("https://bf.test/api/pgi/v1/events/" + (i ? e.id + "/ack" : "claim"));
      expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { "X-Silo": "BI" } });
      const token = new Headers(init?.headers).get("authorization")!.slice(7);
      const claims = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        issuer: "bi-server",
        audience: "bf-server",
      }) as jwt.JwtPayload;
      expect(claims).toMatchObject({ kind: "service", silo: "BI", scope: "pgi:events" });
      expect(claims.exp! - claims.iat!).toBe(60);
      expect(init?.body).toBe(i ? JSON.stringify({ lease: e.lease }) : undefined);
    }
  });
  it("isolates malformed, expired and foreign leases and rejects changed replays", async () => {
    const e = page();
    const send = transport([
      { ...e, silo: "BF" },
      { ...e, lease_until: time(-10) },
      { ...e, kind: "lead" },
      e,
      { ...e, evidence: { ...e.evidence, email: "changed@x.test" } },
    ]);
    expect(await pullBfEvents(pool, send)).toEqual({ claimed: 5, acknowledged: 1, deferred: 4 });
    expect(await rows("SELECT FROM bi_pgi_bf_events")).toHaveLength(1);
  });
  it("commits before ACK and deduplicates concurrent fresh leases after a 409", async () => {
    const e = page();
    expect((await pullBfEvents(pool, transport([e], 409))).deferred).toBe(1);
    expect(await rows("SELECT FROM bi_pgi_register")).toHaveLength(1);
    await Promise.all([1, 2].map(() => pullBfEvents(pool, transport([{ ...e, lease: randomUUID() }]))));
    expect(await rows("SELECT FROM bi_pgi_evidence WHERE source='pgi_page'")).toHaveLength(1);
    expect(await rows("SELECT FROM bi_engagement_events WHERE contact_id=$1", [contact])).toHaveLength(1);
  });
  it("preserves Tony across a page reschedule and explicit cancellation without reactivating outreach", async () => {
    const [rep] = await rows(
      `WITH rep AS (INSERT INTO bi_field_reps(code,full_name,pin_hash) VALUES('tony','Tony','test') RETURNING id)
   INSERT INTO bi_field_contacts(rep_id,contact_id,source,track_token,audience) SELECT id,$1,'qr','scan','lender' FROM rep RETURNING rep_id`,
      [contact],
    );
    const e = page();
    const created = { ...e, evidence: { ...e.evidence, rep: "tony" } };
    await pullBfEvents(pool, transport([created]));
    expect(await rows("SELECT stage FROM bi_engagement WHERE contact_id=$1", [contact])).toEqual([
      { stage: "initial_call" },
    ]);
    const frozen = await rows("SELECT * FROM bi_pgi_register");
    expect(frozen[0].rep_id).toBe(rep.rep_id);
    const updated = {
      ...page(),
      occurred_at: time(-5000),
      kind: "updated",
      revision: "updated",
      evidence: { ...created.evidence, previous: e.external_id, start: time(98765432) },
    };
    const cancelled = {
      ...updated,
      id: randomUUID(),
      occurred_at: time(-1000),
      kind: "cancelled",
      revision: "cancelled",
    };
    const oldCancelled = {
      ...created,
      id: randomUUID(),
      occurred_at: time(-3000),
      kind: "cancelled",
      revision: "cancelled",
    };
    await pullBfEvents(pool, transport([oldCancelled, updated]));
    expect(await rows("SELECT kind FROM bi_pgi_bf_bookings")).toEqual([{ kind: "updated" }]);
    await pullBfEvents(pool, transport([cancelled]));
    expect(await rows("SELECT kind FROM bi_pgi_bf_bookings")).toEqual([{ kind: "cancelled" }]);
    expect(await rows("SELECT * FROM bi_pgi_register")).toEqual(frozen);
    expect(await rows("SELECT bf_meeting_at FROM bi_engagement WHERE contact_id=$1", [contact])).toEqual([
      { bf_meeting_at: null },
    ]);
    expect((await registerReport(pool))[0].people[0].call).toBeNull();
    expect(
      await rows("SELECT FROM bi_pgi_evidence WHERE rep_id=$1 AND source='pgi_page'", [rep.rep_id]),
    ).toHaveLength(4);
    expect(await rows("SELECT FROM bi_pgi_outbox")).toHaveLength(0);
  });
  it("updates the same Graph UID, applies explicit cancellation and keeps prior credit", async () => {
    const e = {
      ...page(),
      source: "microsoft_bookings",
      account: "book@bf.test",
      external_id: "uid",
      evidence: { email, start: time(30000), end: time(60000) },
    };
    await pullBfEvents(
      pool,
      transport([
        e,
        {
          ...e,
          id: randomUUID(),
          revision: "2",
          occurred_at: time(-5000),
          kind: "updated",
          evidence: { email, start: time(50000), end: time(80000) },
        },
      ]),
    );
    expect(await rows("SELECT kind FROM bi_pgi_bf_bookings")).toEqual([{ kind: "updated" }]);
    await pullBfEvents(
      pool,
      transport([{ ...e, id: randomUUID(), revision: "3", occurred_at: time(), kind: "cancelled" }]),
    );
    expect(await rows("SELECT kind FROM bi_pgi_bf_bookings")).toEqual([{ kind: "cancelled" }]);
    expect(await rows("SELECT FROM bi_pgi_register")).toHaveLength(1);
  });
  it("records notices and lead forms without granting consent, registering or treating notices as replies", async () => {
    const notice = {
      ...page(),
      source: "linkedin_mail",
      account,
      external_id: "a".repeat(64),
      revision: "1",
      kind: "acceptance_notice",
      resolution: { email },
      evidence: { name: "Test", confidence: "name_only" },
    };
    const lead = {
      ...page(),
      source: "linkedin_form",
      account: "urn:li:sponsoredAccount:12",
      revision: "1",
      kind: "lead",
      evidence: { email, form: "22", campaign: "443" },
    };
    await pullBfEvents(
      pool,
      transport([
        notice,
        { ...notice, id: randomUUID(), external_id: "b".repeat(64), kind: "message_notice" },
        lead,
      ]),
    );
    await syncRegister(pool);
    expect(await rows("SELECT FROM bi_pgi_register")).toHaveLength(0);
    expect(await rows("SELECT FROM bi_pgi_evidence WHERE qualifying=false")).toHaveLength(3);
    expect(await rows("SELECT channel FROM bi_pgi_outbox")).toEqual([{ channel: "human" }, { channel: "human" }]);
    expect(await rows("SELECT FROM bi_contacts WHERE marketing_consent_at IS NOT NULL")).toHaveLength(0);
    expect(canUse({ account, capabilities: new Set(["invite"]), submit: vi.fn() }, account, "invite")).toBe(false);
    expect(bfCapabilities).toMatchObject({
      personalLinkedIn: false,
      enrichment: false,
      contactAdvertising: false,
    });
  });
  it("holds unmatched, suppressed, wrong-account and untrusted rep claims for restricted review", async () => {
    const e = page();
    await pullBfEvents(
      pool,
      transport([
        { ...page(), evidence: { ...e.evidence, rep: "tony" } },
        { ...page(), evidence: { ...e.evidence, email: "missing@bank.test" } },
        {
          ...page(),
          source: "microsoft_bookings",
          account: "other@bf.test",
          evidence: { email, start: time(), end: null },
        },
      ]),
    );
    await rows(
      "INSERT INTO bi_suppressions(contact_id,email,identifier,channel,reason) VALUES($1,$2,$2,'all','unsubscribe')",
      [contact, email],
    );
    await pullBfEvents(pool, transport([e]));
    expect((await rows("SELECT reason FROM bi_pgi_bf_events ORDER BY reason")).map((x) => x.reason)).toEqual([
      "account",
      "identity",
      "rep",
      "suppressed",
    ]);
    expect(await reviewBf(pool, e.id, "reviewer", "retry")).toBe("review");
    expect(await rows("SELECT FROM bi_pgi_register")).toHaveLength(0);
    const app = express();
    app.use((req, res, next) => {
      req.user = { staffUserId: "staff", role: req.header("role") };
      next();
    });
    app.use(acquisitionStaff);
    await request(app).get("/bf/review").set("role", "staff").expect(403);
    await request(app).get("/bf/review").set("role", "admin").set("X-Silo", "BF").expect(403);
    await request(app).get("/bf/review").set("role", "admin").expect(200);
  });
  if (process.env.BF_CONTRACT_REPO)
    it("round trips the pinned BF router, booking publisher, auth, leases and SQL acknowledgement", async () => {
      vi.stubEnv("PGI_EVENTS_ENABLED", "true");
      const { withBf } = await import("./bfContract");
      const bf = await pool.connect();
      try {
        await withBf(bf, secret, async (send, { enqueue, consumePgiBooking }) => {
          await enqueue(bf, {
            source: "linkedin_form",
            account: "urn:li:sponsoredAccount:12",
            id: "response",
            revision: "1",
            kind: "lead",
            at: new Date(),
            evidence: { email, form: "22", name: null, company: null, campaign: null },
          });
          await enqueue(bf, {
            source: "linkedin_mail",
            account,
            id: "b".repeat(64),
            revision: "1",
            kind: "acceptance_notice",
            at: new Date(),
            review: true,
            evidence: { name: "Test", confidence: "name_only" },
          });
          await bf.query("UPDATE pgi_events SET state='ready',resolution=$1 WHERE state='review'", [{ email }]);
          expect((await pullBfEvents(pool, send)).acknowledged).toBe(2);
          expect(await rows("SELECT FROM bi_pgi_register")).toHaveLength(0);
          expect(await rows("SELECT FROM bi_pgi_bf_events WHERE state='applied'")).toHaveLength(2);
          await bf.query(
            `INSERT INTO client_bookings(id,client_email,client_name,starts_at,duration_min,kind,status,pgi)
       VALUES(gen_random_uuid(),$1,'Synthetic',now()+interval '1 day',30,'teams','booked','{"publish":true,"campaign":null,"company":null,"rep":null}');
       `,
            [email],
          );
          await bf.query("UPDATE client_bookings SET graph_event_id='confirmed'");
          const dropAck: typeof fetch = async (input, init) =>
            String(input).endsWith("/ack") ? Promise.reject(Error("offline")) : send(input, init);
          expect((await pullBfEvents(pool, dropAck)).deferred).toBe(1);
          expect(await rows("SELECT FROM bi_pgi_register")).toHaveLength(1);
          await bf.query("UPDATE client_bookings SET status='cancelled'");
          expect((await pullBfEvents(pool, send)).claimed).toBe(0);
          const old = (
            await bf.query("UPDATE pgi_events SET available_at=now() WHERE state='leased' RETURNING id,lease")
          ).rows[0];
          expect((await pullBfEvents(pool, send)).acknowledged).toBe(1);
          expect((await pullBfEvents(pool, send)).acknowledged).toBe(1);
          expect(
            (
              await bf.query(
                "SELECT attempts,state FROM pgi_events WHERE source='pgi_page' ORDER BY attempts DESC",
              )
            ).rows,
          ).toEqual([
            { attempts: 2, state: "delivered" },
            { attempts: 1, state: "delivered" },
          ]);
          expect(await rows("SELECT kind FROM bi_pgi_bf_bookings")).toEqual([{ kind: "cancelled" }]);
          expect(await rows("SELECT FROM bi_pgi_evidence WHERE source='pgi_page'")).toHaveLength(2);
          expect((await bf.query("SELECT lease FROM pgi_events WHERE id=$1", [old.id])).rows[0].lease).not.toBe(
            old.lease,
          );
          vi.stubEnv("PGI_BOOKINGS_SERVICE", "PGI demo");
          vi.stubEnv("PGI_BOOKINGS_STAFF", "staff@bf.test");
          const calendar = {
            id: "graph",
            iCalUId: "shared",
            organizer: { emailAddress: { address: "book@bf.test" } },
            start: { dateTime: time(500000) },
            end: { dateTime: time(900000) },
            body: {
              content: `Customer Info --- Name: Test Person Email: ${email} Notes: private Booking Info --- Service name: PGI demo`,
            },
          };
          for (const [index, kind] of ["created", "updated", "cancelled"].entries()) {
            await consumePgiBooking(bf, "staff@bf.test", {
              ...calendar,
              lastModifiedDateTime: time(-5000 + index * 1000),
              start: { dateTime: time(500000 + index * 60000) },
              isCancelled: index === 2,
            });
            expect((await pullBfEvents(pool, send)).acknowledged).toBe(1);
            expect(await rows("SELECT kind FROM bi_pgi_bf_bookings WHERE source='microsoft_bookings'")).toEqual([
              { kind },
            ]);
          }
        });
      } finally {
        bf.release();
      }
    }, 20000);
});
