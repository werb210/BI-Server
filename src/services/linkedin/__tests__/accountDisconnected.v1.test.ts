// BI_SERVER_LI_ACCOUNT_DISCONNECTED_v1
import { describe, expect, it, vi } from "vitest";
import { accountDue, isDisconnect } from "../autopilot";

describe("disconnected LinkedIn account", () => {
  it("recognises Unipile's disconnect messages", () => {
    expect(isDisconnect(new Error("Account is disconnected."))).toBe(true);
    expect(isDisconnect(new Error("java.lang.SecurityException: Unauthenticated user accessing restricted resource."))).toBe(true);
    expect(isDisconnect(new Error("We only allow 10 requests. Retry in 3 seconds."))).toBe(false);
  });

  it("checks a disconnected account only every 30 minutes", async () => {
    const now = new Date("2026-12-21T15:10:00Z");
    const recent = { query: vi.fn(async () => ({ rows: [{ disconnected_at: now, disconnect_checked_at: new Date(now.getTime() - 5 * 60_000) }], rowCount: 1 })) };
    expect(await accountDue(recent as any, "acc", now)).toBe(false);
    const old = { query: vi.fn(async () => ({ rows: [{ disconnected_at: now, disconnect_checked_at: new Date(now.getTime() - 31 * 60_000) }], rowCount: 1 })) };
    expect(await accountDue(old as any, "acc", now)).toBe(true);
    const fine = { query: vi.fn(async () => ({ rows: [{ disconnected_at: null }], rowCount: 1 })) };
    expect(await accountDue(fine as any, "acc", now)).toBe(true);
  });
});
