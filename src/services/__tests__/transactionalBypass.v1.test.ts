// BI_SERVER_TRANSACTIONAL_BYPASS_UNSUB_v1 - transactional mail reaches an address that once unsubscribed.
import { describe, expect, it, vi } from "vitest";
const sent: any[] = [];
vi.mock("@sendgrid/mail", () => ({ default: { setApiKey: vi.fn(), send: vi.fn(async (m: any) => { sent.push(m); return [{ statusCode: 202 }]; }) } }));
process.env.SENDGRID_API_KEY = "k"; process.env.BI_SENDGRID_FROM_EMAIL = "risk@boreal.financial"; process.env.BI_SENDGRID_UNSUBSCRIBE_GROUP_ID = "9";
const { sendBiMarketingEmail } = await import("../biSendgridService");

describe("transactional BI email", () => {
  it("bypasses unsubscribes; marketing mail keeps the group", async () => {
    await sendBiMarketingEmail({ to: "andrew.p@boreal.financial", subject: "PGI register", html: "<p>x</p>", text: "x", transactional: true } as any);
    expect(sent[0].mailSettings).toEqual({ bypassUnsubscribeManagement: { enable: true } });
    expect(sent[0].asm).toBeUndefined();
    await sendBiMarketingEmail({ to: "a@b.com", subject: "News", html: "<p>x</p>", text: "x" } as any);
    expect(sent[1].mailSettings).toBeUndefined();
    expect(sent[1].asm).toEqual({ groupId: 9 });
  });
});
