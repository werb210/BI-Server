// BI_SERVER_LI_PRODUCT_NOT_ENABLED_v1 - one person LinkedIn refuses ("product ... not enabled") must not stop the sender.
import { describe, expect, it, vi, beforeEach } from "vitest";

const sent: string[] = [];
const steps: Array<[string, string]> = [];
vi.mock("../sequences", () => ({
  graphOf: () => ({ nodes: {} }),
  markAccepted: vi.fn(async () => undefined),
  markStep: vi.fn(async (_db: unknown, enrollment: string, outcome: string) => { steps.push([enrollment, outcome]); }),
  session: vi.fn(async () => ({ open: true, items: [
    { kind: "invite", enrollment_id: "e1", contact_id: "c1", sequence_id: "s1", sequence: "Lenders", node_id: "n", text: null },
    { kind: "invite", enrollment_id: "e2", contact_id: "c2", sequence_id: "s1", sequence: "Lenders", node_id: "n", text: null },
  ] })),
}));
vi.mock("../readBudget", () => ({ needRead: vi.fn(async () => undefined), takeReads: vi.fn(), ReadBudgetSpent: class extends Error {} }));
vi.mock("../unipile", async () => {
  class UnipileError extends Error { constructor(public status: number, m: string) { super(m); } }
  return {
    UnipileError,
    publicIdFromUrl: (u: string | null) => (u ? u.split("/in/")[1] ?? null : null),
    getProfile: vi.fn(async (_a: string, pub: string) => ({ id: pub === "pat-lee" ? "ACoAAclassic" : null })),
    sendInvitation: vi.fn(async (_a: string, id: string) => {
      if (id.startsWith("ACwAA")) throw new UnipileError(403, "The LinkedIn product required for this action is not enabled for this account.");
      sent.push(id);
    }),
    sendMessage: vi.fn(), searchPeople: vi.fn(async () => []), salesNavigatorSearch: vi.fn(), unipileConfigured: () => true,
  };
});

import { runSender, PRODUCT_NOT_ENABLED } from "../autopilot";

function db(urls: Record<string, string | null>) {
  return { query: async (sql: string, p: unknown[] = []) => {
    if (sql.includes("FROM bi_li_sequences WHERE autopilot")) return { rows: [{ id: "s1" }] };
    if (sql.includes("SELECT c.linkedin_provider_id")) return { rows: [{ linkedin_provider_id: p[0] === "c1" ? "ACwAAsalesnav" : "ACoAAother", linkedin_url: urls[String(p[0])] }] };
    if (sql.includes("SELECT linkedin_provider_id, linkedin_url FROM bi_contacts")) return { rows: [{ linkedin_provider_id: "ACwAAsalesnav", linkedin_url: urls[String(p[0])] }] };
    return { rows: [] };
  } };
}

describe("a person LinkedIn won't act on", () => {
  beforeEach(() => { sent.length = 0; steps.length = 0; });
  it("recognises the message", () => {
    expect(PRODUCT_NOT_ENABLED.test("The LinkedIn product required for this action is not enabled for this account. See https://developer.unipile.com")).toBe(true);
  });
  it("retries with the classic id from the public profile, then carries on", async () => {
    const out = await runSender(db({ c1: "https://www.linkedin.com/in/pat-lee", c2: null }) as any, { user_id: "u", user_name: "Todd", account_id: "acc" });
    expect(sent).toEqual(["ACoAAclassic", "ACoAAother"]);
    expect(out).toMatchObject({ done: 2, failed: 0 });
  });
  it("skips only that person when there's no public profile, and still invites the next", async () => {
    const out = await runSender(db({ c1: null, c2: null }) as any, { user_id: "u", user_name: "Todd", account_id: "acc" });
    expect(steps).toContainEqual(["e1", "skipped"]);
    expect(sent).toEqual(["ACoAAother"]);
    expect(out).toMatchObject({ done: 1, failed: 0 });
  });
});
