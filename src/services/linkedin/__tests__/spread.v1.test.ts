// BI_SERVER_LI_SPREAD_v1 - LinkedIn actions spread over the day.
import { beforeEach, describe, expect, it } from "vitest";
import { _resetSpread, gapMinutes, senderReady } from "../autopilot";

const db = (last: Date | null, perDay = 40) => ({
  query: async (sql: string) => {
    if (sql.includes("max(done_at) FROM bi_li_actions")) return { rows: [{ last, per_day: perDay }], rowCount: 1 };
    throw new Error("unexpected " + sql.slice(0, 60));
  },
});

describe("spread over the day", () => {
  beforeEach(() => _resetSpread());
  it("40 a day means about 10 minutes apart (7 to 15 with the random part); never under 4 minutes before the random part", () => {
    expect(gapMinutes(40, 0.5)).toBeCloseTo(10.5, 1);
    expect(gapMinutes(40, 0)).toBeCloseTo(7.35, 1);
    expect(gapMinutes(40, 1)).toBeCloseTo(13.65, 1);
    expect(gapMinutes(120, 0.5)).toBe(4); // BI_SERVER_LI_HIGHER_LIMITS_v1 - 100 a day fits in the 9 to 4 window
    expect(gapMinutes(100, 0.5)).toBeCloseTo(4.2, 1);
  });
  it("waits after the last action, then goes", async () => {
    const last = new Date("2026-12-22T15:00:00Z");
    expect(await senderReady(db(last) as any, "u1", new Date("2026-12-22T15:05:00Z"), 0.5)).toBe(false);
    expect(await senderReady(db(last) as any, "u1", new Date("2026-12-22T15:11:00Z"), 0.5)).toBe(true);
  });
  it("no action yet: ready at once", async () => {
    expect(await senderReady(db(null) as any, "u2", new Date("2026-12-22T15:00:00Z"), 0.5)).toBe(true);
  });
});

import { INVITE_LIMIT, ALREADY_INVITED } from "../autopilot";
describe("BI_SERVER_LI_HIGHER_LIMITS_v1 - LinkedIn's weekly invitation limit", () => {
  it("is recognised, and not confused with an invitation already sent", () => {
    expect(INVITE_LIMIT.test("You've reached the weekly invitation limit")).toBe(true);
    expect(INVITE_LIMIT.test("limit_exceeded")).toBe(true);
    expect(ALREADY_INVITED.test("You've reached the weekly invitation limit")).toBe(false);
    expect(INVITE_LIMIT.test("profile not found")).toBe(false);
  });
});
