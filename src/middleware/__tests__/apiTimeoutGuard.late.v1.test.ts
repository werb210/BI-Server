// BI_SERVER_LATE_RESPONSE_v1
import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { muteLateResponse } from "../apiTimeoutGuard";

describe("late response after a timeout", () => {
  it("turns the response methods into no-ops", () => {
    const calls: string[] = [];
    const res: any = { status: () => calls.push("status"), json: () => calls.push("json"), setHeader: () => calls.push("h") };
    muteLateResponse({ id: "r1", method: "GET", path: "/api/x" } as any, res, Date.now());
    expect(res.status(500)).toBe(res);
    expect(res.json({ error: "list_failed" })).toBe(res);
    res.setHeader("x", "y");
    expect(calls).toEqual([]);
  });

  it("a real response that already went out takes the late answer without throwing", async () => {
    const app = express();
    let lateError: unknown = null;
    app.get("/api/slow", (req, res) => {
      res.status(503).json({ error: "server_timeout" }); // what the guard sends
      muteLateResponse(req, res, Date.now());
      try { res.status(500).json({ error: "list_failed" }); } catch (e) { lateError = e; }
    });
    const r = await request(app).get("/api/slow");
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("server_timeout");
    expect(lateError).toBeNull();
  });
});
