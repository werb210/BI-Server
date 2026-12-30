// BI_SERVER_LI_NO_SUBSCRIPTION_v1 - a lapsed Unipile plan stops the sender for an hour instead of retrying every pass.
import { describe, expect, it, vi } from "vitest";

const sessionMock = vi.hoisted(() => vi.fn(async () => ({ open: true, items: [
  { kind: "message", enrollment_id: "e1", contact_id: "c1", sequence_id: "s1", sequence: "Lenders", node_id: "n", text: "hi" },
  { kind: "message", enrollment_id: "e2", contact_id: "c2", sequence_id: "s1", sequence: "Lenders", node_id: "n", text: "hi" },
] })));
const sendMessage = vi.hoisted(() => vi.fn());
vi.mock("../sequences", () => ({ graphOf: () => ({ nodes: {} }), markAccepted: vi.fn(), markStep: vi.fn(), session: sessionMock }));
vi.mock("../readBudget", () => ({ needRead: vi.fn(), takeReads: vi.fn(), ReadBudgetSpent: class extends Error {} }));
vi.mock("../unipile", async () => {
  class UnipileError extends Error { constructor(public status: number, m: string) { super(m); } }
  sendMessage.mockImplementation(async () => { throw new UnipileError(402, "You must have an active subscription to use the API."); });
  return { UnipileError, publicIdFromUrl: () => null, getProfile: vi.fn(), sendInvitation: vi.fn(), sendMessage, searchPeople: vi.fn(async () => []), salesNavigatorSearch: vi.fn(), unipileConfigured: () => true };
});
import { runSender, _resetInvitePause } from "../autopilot";

const db = { query: async (sql: string) => {
  if (sql.includes("FROM bi_li_sequences WHERE autopilot")) return { rows: [{ id: "s1" }] };
  if (sql.includes("SELECT c.linkedin_provider_id")) return { rows: [{ linkedin_provider_id: "ACoAA1", linkedin_url: null }] };
  return { rows: [] };
} };

describe("BI_SERVER_LI_NO_SUBSCRIPTION_v1", () => {
  it("stops at the first refusal and skips the next passes", async () => {
    _resetInvitePause();
    const first = await runSender(db as any, { user_id: "u", user_name: "Todd", account_id: "acc" });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(first.failed).toBe(0);
    await runSender(db as any, { user_id: "u", user_name: "Todd", account_id: "acc" });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sessionMock).toHaveBeenCalledTimes(1);
  });
});
