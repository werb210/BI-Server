// BI_SERVER_LI_READ_BUDGET_v1
import { describe, expect, it, vi } from "vitest";
import { LIMITS, limitFor, takeReads } from "../readBudget";

describe("LinkedIn daily read allowance", () => {
  it("is smaller in an account's first two weeks", async () => {
    const warm = { query: vi.fn(async () => ({ rows: [{ warm_from: new Date() }] })) };
    const old = { query: vi.fn(async () => ({ rows: [{ warm_from: new Date(Date.now() - 20 * 86_400_000) }] })) };
    expect(await limitFor(warm as any, "a", "profile")).toBe(LIMITS.profile.warm);
    expect(await limitFor(old as any, "a", "profile")).toBe(LIMITS.profile.normal);
    expect(await limitFor(warm as any, "a", "relations")).toBe(4);
  });

  it("grants nothing when nothing is asked for and never asks the database to count", async () => {
    const db = { query: vi.fn(async (sql: string) => (sql.includes("warm_from") ? { rows: [{ warm_from: new Date() }] } : { rows: [] })) };
    expect(await takeReads(db as any, "a", "relations", 0)).toBe(0);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("returns what the database granted", async () => {
    const db = { query: vi.fn(async (sql: string) => (sql.includes("warm_from") ? { rows: [{ warm_from: new Date(0) }] } : sql.startsWith("UPDATE") ? { rows: [{ granted: 20 }] } : { rows: [] })) };
    expect(await takeReads(db as any, "a", "search", 50)).toBe(20);
  });
});
