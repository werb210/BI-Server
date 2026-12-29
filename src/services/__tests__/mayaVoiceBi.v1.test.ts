import { describe, it, expect } from "vitest";
import { findBi, moveBiStage, addBiNote } from "../mayaVoiceBi";

const APP = "11111111-1111-4111-8111-111111111111";
function fakePool(stage = "new_application") {
  const calls: string[] = [];
  const pool = {
    calls,
    async query(sql: string) {
      calls.push(sql);
      if (sql.includes("enum_range")) return { rows: ["new_application", "under_review", "declined"].map((v) => ({ v })) };
      if (sql.includes("FROM bi_applications a LEFT JOIN bi_companies")) return { rows: [{ id: APP, label: "Rivera Ltd", stage }] };
      if (sql.includes("FROM bi_applications a\n")) return { rows: [{ id: APP, label: "Rivera Ltd", stage, updated_at: null }] };
      if (sql.includes("FROM bi_contacts c\n")) return { rows: [] };
      if (sql.includes("INSERT INTO bi_notes")) return { rows: [{ id: "n1" }] };
      return { rows: [] };
    },
  };
  return pool;
}

describe("BI_SERVER_MAYA_VOICE_v1", () => {
  it("needs a real search term", async () => {
    expect((await findBi(fakePool() as any, " ")).ok).toBe(false);
  });
  it("finds files", async () => {
    const r = await findBi(fakePool() as any, "rivera");
    expect(r.hits[0]).toMatchObject({ kind: "application", label: "Rivera Ltd" });
  });
  it("refuses an unknown stage and never updates", async () => {
    const p = fakePool();
    expect(await moveBiStage(p as any, { applicationId: APP, stage: "funded" })).toMatchObject({ ok: false, error: "invalid_stage" });
    expect(p.calls.some((s) => s.includes("UPDATE bi_applications"))).toBe(false);
  });
  it("moves a stage, queues a purge for a closed file and logs the change", async () => {
    const p = fakePool();
    expect(await moveBiStage(p as any, { applicationId: APP, stage: "declined", staffName: "Todd" })).toMatchObject({ ok: true, from: "new_application", to: "declined" });
    expect(p.calls.some((s) => s.includes("bi_purge_queue"))).toBe(true);
    expect(p.calls.some((s) => s.includes("INSERT INTO bi_activity"))).toBe(true);
  });
  it("rejects a bad id and an empty note", async () => {
    expect((await addBiNote(fakePool() as any, { applicationId: "x", body: "hi" })).error).toBe("application_not_found");
    expect((await addBiNote(fakePool() as any, { applicationId: APP, body: " " })).error).toBe("body_required");
  });
});
