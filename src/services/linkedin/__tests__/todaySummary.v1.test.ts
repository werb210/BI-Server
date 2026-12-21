// BI_SERVER_LI_TODAY_v1
import { describe, expect, it, vi } from "vitest";
import { todaySummary } from "../sequences";

describe("todaySummary", () => {
  it("reports today's steps by kind without claiming anyone", async () => {
    const db = { query: vi.fn(async (sql: string) => {
      if (/GROUP BY kind/.test(sql)) return { rows: [{ kind: "visit", n: 38 }] };
      if (/count\(\*\) FILTER/.test(sql)) return { rows: [{ today: 38, invites_today: 0, invites_week: 0 }] };
      if (/node_id = 'invite'/.test(sql)) return { rows: [{ n: 38 }] };
      return { rows: [] };
    }) };
    const r = await todaySummary(db as any, { id: "u1", name: "Todd" });
    expect(r.done_today).toBe(38);
    expect(r.kinds.visit).toBe(38);
    expect(r.lined_up_for_invite).toBe(38);
    expect(db.query.mock.calls.some(([sql]) => /^\s*UPDATE/i.test(String(sql)))).toBe(false);
  });
});
