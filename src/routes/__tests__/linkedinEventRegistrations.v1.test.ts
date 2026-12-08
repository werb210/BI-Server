// BI_SERVER_MARKETING_EVENTS_LINKEDIN_v1
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { answerBySql, callsMatching } from "../../__tests__/helpers/answerBySql";

const h = vi.hoisted(() => ({ q: vi.fn(), sync: vi.fn() }));
vi.mock("../../db", () => ({ pool: { query: (...a: unknown[]) => h.q(...a) } }));
vi.mock("../../services/pgiRegister/register", () => ({ syncRegister: (...a: unknown[]) => h.sync(...a) }));

import router from "../biLinkedInEventRegistrations";
import { serviceSecret, signBiToken } from "../../platform/serviceTokens";

const app = () => { const a = express(); a.use(express.json()); a.use("/api/v1/bi", router); return a; };
const post = (b: unknown, auth = true) => {
  const r = request(app()).post("/api/v1/bi/marketing-events/linkedin-registrations/from-bf");
  return (auth ? r.set("Authorization", `Bearer ${signBiToken({ kind: "service", source: "bf-server" } as any, "5m", serviceSecret())}`) : r).send(b as object);
};

beforeEach(() => {
  h.sync.mockReset(); h.sync.mockResolvedValue(0);
  h.q.mockReset();
  h.q.mockImplementation(answerBySql([
    [/FROM bi_marketing_events WHERE linkedin_event_id/, { rows: [{ id: "ev-1", d: "2027-03-14" }] }],
    [/FROM bi_contacts WHERE lower\(btrim\(email\)\)/, { rows: [] }],
    [/FROM bi_companies WHERE/, { rows: [] }],
    ["INSERT INTO bi_companies", { rows: [{ id: "co-1" }] }],
    ["INSERT INTO bi_contacts", { rows: [{ id: "c-1" }] }],
    ["INSERT INTO bi_marketing_event_contacts", { rows: [] }],
  ]));
});

describe("LinkedIn event registrations from BF", () => {
  it("refuses calls without the service token", async () => {
    expect((await post({ linkedin_event_id: "123" }, false)).status).toBe(401);
  });
  it("adds the registrant to the event published as that LinkedIn event, audience other", async () => {
    const r = await post({ linkedin_event_id: "7123456789", person: { full_name: "Pat Lee", email: "pat@bank.com", company: "First Bank", title: "VP Lending" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, matched: true, event_id: "ev-1", contact_id: "c-1", contact_created: true });
    const ins = callsMatching(h.q, "INSERT INTO bi_marketing_event_contacts")[0]!;
    expect(String(ins[0])).toContain("'other'");
    expect(h.sync).toHaveBeenCalled();
  });
  it("says matched:false when no event is linked to that LinkedIn event", async () => {
    h.q.mockImplementation(answerBySql([[/FROM bi_marketing_events WHERE linkedin_event_id/, { rows: [] }]]));
    expect((await post({ linkedin_event_id: "1" })).body).toEqual({ ok: true, matched: false });
  });
});
