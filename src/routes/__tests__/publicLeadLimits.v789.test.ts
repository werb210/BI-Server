import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import { answerBySql } from "../../__tests__/helpers/answerBySql";

const queryMock = vi.fn();
vi.mock("../../db", () => ({ pool: { query: (...a: unknown[]) => queryMock(...a) } }));
vi.mock("../../platform/env", () => ({
  env: { TWILIO_ACCOUNT_SID: "AC_test", TWILIO_AUTH_TOKEN: "tok", TWILIO_FROM: "+15555550000", ALERT_SMS_TO: "+15555550001" },
}));
const smsCreate = vi.fn();
vi.mock("twilio", () => ({ default: () => ({ messages: { create: (...a: unknown[]) => smsCreate(...a) } }) }));
const mailSend = vi.fn();
vi.mock("@sendgrid/mail", () => ({ default: { setApiKey: vi.fn(), send: (...a: unknown[]) => mailSend(...a) } }));
vi.mock("../../services/crmMirrorService", () => ({ mirrorToContact: vi.fn().mockResolvedValue({ contact_id: "c1" }) }));
const notifyStaffMock = vi.fn();
vi.mock("../../services/staffNotifyService", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../services/staffNotifyService")>();
  return { ...real, notifyStaff: (...a: unknown[]) => notifyStaffMock(...a) };
});

process.env.SENDGRID_API_KEY = "SG.test";
process.env.SENDGRID_FROM = "hello@example.com";

import chatRouter from "../chat";
import contactRouter from "../biContactFormRoutes";
import { resetStaffAlertThrottle } from "../../services/staffNotifyService";

function app() {
  const a = express();
  a.use(express.json());
  a.use("/api/v1", chatRouter);
  a.use("/api/v1", contactRouter);
  a.get("/api/v1/unrelated", (_req, res) => res.json({ ok: true }));
  return a;
}

let ipSeq = 1;
const freshIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`;

beforeEach(() => {
  queryMock.mockReset().mockImplementation(answerBySql([["INSERT INTO maya_leads", { rows: [{ id: 1 }] }]]));
  smsCreate.mockReset().mockResolvedValue({ sid: "S1" });
  mailSend.mockReset().mockResolvedValue([{}]);
  notifyStaffMock.mockReset().mockResolvedValue({ sent: 1, skipped: 0 });

  resetStaffAlertThrottle();
});
afterEach(() => vi.useRealTimers());

const chat = (a: express.Express, ip: string, body: Record<string, unknown>) =>
  request(a).post("/api/v1/maya-chat").set("X-Forwarded-For", ip).send(body);
const lead = (a: express.Express, ip: string, body: Record<string, unknown>) =>
  request(a).post("/api/v1/crm/lead").set("X-Forwarded-For", ip).send(body);

describe("rate limits: 5 per minute, 30 per day per IP", () => {
  for (const [label, send] of [
    ["crm/lead", (a: express.Express, ip: string) => lead(a, ip, { name: "N", email: "n@example.com", phone: "+14165550100" })],
  ] as const) {
    it(`${label}: the 6th request in a minute is 429; another IP and other routes are unaffected`, async () => {
      const a = app();
      const ip = freshIp();
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await send(a, ip)).status);
      expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
      expect(statuses[5]).toBe(429);
      expect((await send(a, freshIp())).status).toBe(200);
      expect((await request(a).get("/api/v1/unrelated").set("X-Forwarded-For", ip)).status).toBe(200);
    });

    it(`${label}: the 31st request in a day is 429 even when spread over minutes`, async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      let now = new Date("2026-10-11T08:00:00Z").getTime();
      vi.setSystemTime(now);
      const a = app();
      const ip = freshIp();
      for (let batch = 0; batch < 6; batch++) {
        for (let i = 0; i < 5; i++) expect((await send(a, ip)).status).toBe(200);
        now += 61_000;
        vi.setSystemTime(now);
      }
      expect((await send(a, ip)).status).toBe(429);
    });
  }
});

describe("staff SMS alerts: once per 10 minutes per sender", () => {
  it("crm/lead texts staff once per phone, and once per IP", async () => {
    const a = app();
    const ip = freshIp();
    await lead(a, ip, { name: "A", email: "a@example.com", phone: "+14165550101" });
    await lead(a, ip, { name: "A", email: "a@example.com", phone: "+14165550101" });
    await lead(a, ip, { name: "B", email: "b@example.com", phone: "+14165550102" }); // same IP
    await lead(a, freshIp(), { name: "A", email: "a@example.com", phone: "(416) 555-0101" }); // same phone
    expect(notifyStaffMock).toHaveBeenCalledTimes(1);
    await lead(a, freshIp(), { name: "C", email: "c@example.com", phone: "+14165550103" });
    expect(notifyStaffMock).toHaveBeenCalledTimes(2);
  });

  it("crm/lead texts again once 10 minutes have passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-11T09:00:00Z"));
    const a = app();
    const ip = freshIp();
    await lead(a, ip, { name: "A", email: "a@example.com", phone: "+14165550104" });
    vi.setSystemTime(new Date("2026-10-11T09:09:00Z"));
    await lead(a, ip, { name: "A", email: "a@example.com", phone: "+14165550104" });
    expect(notifyStaffMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-10-11T09:10:01Z"));
    await lead(a, ip, { name: "A", email: "a@example.com", phone: "+14165550104" });
    expect(notifyStaffMock).toHaveBeenCalledTimes(2);
  });


  it.each(["email","linkedin","voice","sms","draft","chat"])("rejects direct external AI requests for %s without side effects", async channel => {
    const a = app();
    const body = { message: "my email is one@example.com", channel };
    expect((await chat(a, freshIp(), body)).status).toBe(403);
    expect((await request(a).post("/api/v1/bi/maya/" + channel).send(body)).status).toBe(403);
    expect(smsCreate).not.toHaveBeenCalled();
    expect(mailSend).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
  });
});

// BI_SERVER_US_LENDERS_QUICK - the event page may send just an email or a mobile; other forms still need all three.
describe("the US lenders quick lead", () => {
  it("accepts an email on its own and files it as a US lenders lead", async () => {
    const { mirrorToContact } = await import("../../services/crmMirrorService");
    (mirrorToContact as ReturnType<typeof vi.fn>).mockClear();
    const r = await request(app()).post("/api/v1/crm/lead").set("X-Forwarded-For", freshIp()).send({ source: "us_lenders_quick", email: "pat@firstsample.example" });
    expect(r.status).toBe(200);
    expect(mirrorToContact).toHaveBeenCalledWith(expect.objectContaining({ full_name: "pat@firstsample.example", email: "pat@firstsample.example", phone_e164: null, extra_tags: ["contact_form", "us_lenders"] }));
  });
  it("accepts a mobile number on its own", async () => {
    const r = await request(app()).post("/api/v1/crm/lead").set("X-Forwarded-For", freshIp()).send({ source: "us_lenders_quick", phone: "512-555-0142", name: "Pat Lee" });
    expect(r.status).toBe(200);
  });
  it("still refuses an empty quick lead, and an ordinary lead without a phone", async () => {
    expect((await request(app()).post("/api/v1/crm/lead").set("X-Forwarded-For", freshIp()).send({ source: "us_lenders_quick" })).status).toBe(400);
    expect((await request(app()).post("/api/v1/crm/lead").set("X-Forwarded-For", freshIp()).send({ name: "Pat", email: "pat@firstsample.example" })).status).toBe(400);
  });
});
