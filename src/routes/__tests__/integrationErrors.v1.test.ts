// BI_SERVER_INTEGRATION_ERRORS_v1
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { answerBySql } from "../../__tests__/helpers/answerBySql";

const h = vi.hoisted(() => ({ q: vi.fn() }));
vi.mock("../../db", () => ({ pool: { query: (...a: unknown[]) => h.q(...a) } }));
import router from "../biIntegrationErrorRoutes";

const app = express(); app.use(express.json()); app.use("/api/v1/bi", router);

describe("BI integration errors", () => {
  beforeEach(() => {
    h.q.mockReset();
    h.q.mockImplementation(answerBySql([
      [/GROUP BY service/, { rows: [{ service: "sendgrid", open: 3, last_at: null }] }],
      [/SELECT id::text/, { rows: [{ id: "e1", service: "sendgrid", kind: "send_failed", message: "SendGrid returned 400" }] }],
      [/UPDATE bi_integration_errors/, { rows: [], rowCount: 2 }],
    ]));
  });
  it("lists open errors with counts per service", async () => {
    const r = await request(app).get("/api/v1/bi/integration-errors");
    expect(r.status).toBe(200);
    expect(r.body.errors[0].kind).toBe("send_failed");
    expect(r.body.services.sendgrid.open).toBe(3);
    expect(r.body.services.twilio.open).toBe(0);
  });
  it("resolves all for a service", async () => {
    const r = await request(app).post("/api/v1/bi/integration-errors/resolve-all").send({ service: "sendgrid" });
    expect(r.body.resolved).toBe(2);
  });
});
