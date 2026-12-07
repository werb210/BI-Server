// BI_SERVER_MARKETING_EVENTS_v1
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { answerBySql } from "../../__tests__/helpers/answerBySql";
import { addDays, cleanEvent } from "../../services/marketingEvents/events";

const h = vi.hoisted(() => ({ q: vi.fn(), calls: [] as Array<[string, unknown[]]> }));
vi.mock("../../db", () => ({ pool: { query: (sql: string, p: unknown[]) => { h.calls.push([sql, p]); return h.q(sql, p); } } }));
import { marketingEventsRouter } from "../biMarketingEventRoutes";

const EV = "11111111-1111-4111-8111-111111111111";
const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as any).user = { name: "Tony", role: "staff" }; next(); });
app.use("/api/v1/bi", marketingEventsRouter);

describe("marketing events", () => {
  beforeEach(() => {
    h.calls = [];
    h.q.mockReset();
    h.q.mockImplementation(answerBySql([
      [/INSERT INTO bi_pgi_register/, { rows: [], rowCount: 1 }],
      [/INSERT INTO bi_marketing_events \(/, { rows: [{ id: EV }] }],
      [/SELECT 1 FROM bi_marketing_events/, { rows: [{ "?column?": 1 }] }],
      [/FROM bi_marketing_events e LEFT JOIN bi_field_reps fr ON fr.id = e.rep_id WHERE e.id/, { rows: [{ id: EV, name: "CBA Expo" }] }],
      [/FROM bi_marketing_event_tasks WHERE event_id/, { rows: [{ id: "t1", title: "Register or book the booth" }] }],
      [/FROM bi_marketing_event_contacts m/, { rows: [] }],
      [/SELECT id::text, company_id::text FROM bi_contacts WHERE lower/, { rows: [] }],
      [/FROM bi_companies WHERE/, { rows: [] }],
      [/INSERT INTO bi_companies/, { rows: [{ id: "co1" }] }],
      [/INSERT INTO bi_contacts/, { rows: [{ id: "c1" }] }],
      [/coalesce\(ends_on, starts_on, current_date\)/, { rows: [{ d: "2027-03-12" }] }],
      [/tasks_total/, { rows: [{ id: EV, name: "CBA Expo", follow_ups_due: 2 }] }],
    ]));
  });

  it("creates an event with the starting checklist dated from the event", async () => {
    const r = await request(app).post("/api/v1/bi/marketing-events").send({ name: "CBA Expo", starts_on: "2027-03-10", ends_on: "2027-03-12" });
    expect(r.status).toBe(201);
    const tasks = h.calls.filter(([s]) => s.includes("INSERT INTO bi_marketing_event_tasks"));
    expect(tasks.length).toBe(6);
    expect(tasks[0][1]).toContain("2027-01-24"); // booth: 45 days before the start
    expect(tasks[5][1]).toContain("2027-03-15"); // follow-ups: 3 days after the end
  });

  it("refuses an event without a name", async () => {
    const r = await request(app).post("/api/v1/bi/marketing-events").send({});
    expect(r.status).toBe(400);
    expect(r.body.errors.name).toBeTruthy();
  });

  it("adds a person met, links their firm and syncs the PGI register", async () => {
    const r = await request(app).post(`/api/v1/bi/marketing-events/${EV}/people`)
      .send({ full_name: "Jane Banker", email: "Jane@Bank.com", company: "First Bank", audience: "bank" });
    expect(r.status).toBe(201);
    expect(r.body.contact_created).toBe(true);
    expect(r.body.registered).toBe(1);
    const link = h.calls.find(([s]) => s.includes("INSERT INTO bi_marketing_event_contacts"))!;
    expect(link[1]).toEqual([EV, "c1", "bank", null, "2027-03-14", "Tony"]);
    const contact = h.calls.find(([s]) => s.includes("INSERT INTO bi_contacts"))!;
    expect(contact[1]).toContain("jane@bank.com");
    expect(contact[1]).toContain("co1");
  });

  it("lists events with follow-ups due", async () => {
    const r = await request(app).get("/api/v1/bi/marketing-events");
    expect(r.body.events[0].follow_ups_due).toBe(2);
  });

  it("only an Admin removes an event", async () => {
    const r = await request(app).delete(`/api/v1/bi/marketing-events/${EV}`);
    expect(r.status).toBe(403);
  });
});

describe("event helpers", () => {
  it("adds days across months", () => expect(addDays("2027-02-27", 3)).toBe("2027-03-02"));
  it("rejects an end before the start", () => {
    expect(cleanEvent({ name: "x", starts_on: "2027-03-10", ends_on: "2027-03-01" }, false).problems.ends_on).toBeTruthy();
  });
});
