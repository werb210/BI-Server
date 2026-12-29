// BI_SERVER_UNIPILE_v1
import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicIdFromUrl, sendMessage, setUnipileFetch, verifySignature } from "../unipile";
import { engaged, handleWebhook, phoneInText } from "../autopilot";

const sign = (body: string, secret: string, t: number) => `t=${t},v0=${crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

function fakeDb(answers: Array<[RegExp, any[]]>) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const hit = answers.find(([re]) => re.test(sql));
      return { rows: hit ? hit[1] : [], rowCount: hit ? hit[1].length : 0 };
    }),
  };
}

afterEach(() => { setUnipileFetch(null); delete process.env.UNIPILE_API_KEY; });

describe("Unipile client", () => {
  it("checks the webhook signature and its age", () => {
    const now = 1_800_000_000_000, t = now / 1000, body = '{"event":"message.new"}';
    expect(verifySignature(body, sign(body, "s3cret", t), "s3cret", now)).toBe(true);
    expect(verifySignature(body + " ", sign(body, "s3cret", t), "s3cret", now)).toBe(false);
    expect(verifySignature(body, sign(body, "s3cret", t - 400), "s3cret", now)).toBe(false);
    expect(verifySignature(body, undefined, "s3cret", now)).toBe(false);
  });
  it("reads the public id from a profile link", () => {
    expect(publicIdFromUrl("https://www.linkedin.com/in/jane-doe-123/")).toBe("jane-doe-123");
    expect(publicIdFromUrl("https://example.com")).toBeNull();
  });
  it("sends a video message as an attachment, and InMail with the LinkedIn flag", async () => {
    process.env.UNIPILE_API_KEY = "k";
    const f = vi.fn(async () => new Response(JSON.stringify({ chat_id: "c1" }), { status: 201 }));
    setUnipileFetch(f as any);
    await sendMessage("acc_1", "ACoX", "Hi", { attachments: [{ content: "AAAA", content_type: "video/mp4", filename: "v.mp4" }] });
    await sendMessage("acc_1", "ACoX", "Hi", { inmail: true });
    const [url, init] = (f.mock.calls[0] as any);
    expect(url).toBe("https://api.unipile.com/v2/acc_1/inboxes/CLASSIC_PRIMARY/chats/send");
    expect((init as any).headers["X-API-KEY"]).toBe("k");
    expect(JSON.parse((init as any).body).attachments[0].content_type).toBe("video/mp4");
    expect(JSON.parse((f.mock.calls[1] as any)[1].body).specifics).toEqual({ linkedin: { classic: { inmail: true } } });
  });
});

describe("engagement from LinkedIn", () => {
  const C = "11111111-1111-4111-8111-111111111111";
  it("a read receipt is engagement: stops LinkedIn and email, tasks the owner", async () => {
    const db = fakeDb([
      [/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]],
      [/FROM bi_contacts WHERE linkedin_provider_id/, [{ id: C }]],
      [/UPDATE bi_li_enrollments SET status = 'engaged'/, [{ id: "e1", assigned_to: "todd", sequence_id: "s1" }]],
      [/SELECT full_name, organization_name/, [{ full_name: "Jane Doe", organization_name: "Acme Bank" }]],
    ]);
    const task = vi.fn(async () => ({ ok: true }));
    const out = await handleWebhook(db as any, task, { event: "message.receipt.read", account_id: "acc_1", payload: { chat_id: "c", message_id: "m", user_id: "ACoJANE" } });
    expect(out).toBe("read");
    expect(db.calls.some((c) => /UPDATE bi_flow_members SET status = 'stopped', stop_reason = 'engaged_linkedin'/.test(c.sql))).toBe(true);
    expect(task).toHaveBeenCalledWith("todd", expect.stringContaining("Jane Doe"), expect.any(String));
  });
  it("our own read or message is ignored", async () => {
    const db = fakeDb([[/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]]]);
    expect(await handleWebhook(db as any, null, { event: "message.receipt.read", account_id: "acc_1", payload: { user_id: "ACoME" } })).toBe("own_read");
    expect(await handleWebhook(db as any, null, { event: "message.new", account_id: "acc_1", payload: { is_sender: true, sender_id: "ACoME" } })).toBe("own_message");
  });
  it("an accepted invitation is NOT engagement", async () => {
    const db = fakeDb([
      [/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]],
      [/FROM bi_contacts WHERE linkedin_provider_id/, [{ id: C }]],
    ]);
    expect(await handleWebhook(db as any, null, { event: "relation.new", account_id: "acc_1", payload: { id: "ACoJANE" } })).toBe("accepted");
    expect(db.calls.some((c) => /status = 'engaged'/.test(c.sql))).toBe(false);
  });
  it("engaged with nothing running does nothing more", async () => {
    const db = fakeDb([]);
    expect(await engaged(db as any, null, { contactId: C, how: "replied" })).toEqual({ stopped: 0 });
  });
});

import { sameperson } from "../autopilot";
describe("BI_SERVER_UNIPILE_LOOKUP_v1 - finding a contact with no LinkedIn link", () => {
  const c = { first_name: "Jane", last_name: "Doe", full_name: "Jane Doe", company: "Northview Bank" };
  it("matches name and firm", () => {
    expect(sameperson({ id: "a", display_name: "Jane Doe, CFA", headline: "VP Lending at Northview Bank" }, c)).toBe(true);
  });
  it("rejects another firm or another name", () => {
    expect(sameperson({ id: "a", display_name: "Jane Doe", headline: "Realtor at Sunrise Homes" }, c)).toBe(false);
    expect(sameperson({ id: "a", display_name: "Janet Smith", headline: "Northview Bank" }, c)).toBe(false);
  });

  // BI_SERVER_LI_INBOUND_MATCH_v1
  it("a Sales Navigator reply is matched by its chat when the sender id is unknown", async () => {
    const db = fakeDb([
      [/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]],
      [/WHERE linkedin_provider_id = \$1/, []],
      [/detail->>'chat_id' = \$1/, [{ id: "c-keith" }]],
    ]);
    const out = await handleWebhook(db as any, null, { event: "message.new", account_id: "acc_1", payload: { sender_id: "SN-1", chat_id: "SALES_NAV_1", text: "Feel free to call me" } });
    expect(out).toBe("replied");
    expect(db.calls.some((c: any) => /INSERT INTO bi_li_events/.test(c.sql) && c.params[0] === "c-keith" && c.params[3] === "replied")).toBe(true);
  });
  it("a reply from someone not in the CRM is kept and becomes a task", async () => {
    const db = fakeDb([
      [/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]],
    ]);
    const task = vi.fn(async () => ({ ok: true }));
    const out = await handleWebhook(db as any, task, { event: "message.new", account_id: "acc_1", payload: { sender_id: "SN-9", chat_id: "x", text: "hello", sender: { attendee_name: "New Person" } } });
    expect(out).toBe("unmatched_saved");
    expect(db.calls.some((c: any) => /INSERT INTO bi_li_events/.test(c.sql) && c.params[3] === "replied_unmatched")).toBe(true);
    expect(task).toHaveBeenCalledWith("todd", "LinkedIn reply from New Person", expect.stringContaining("hello"));
  });
  it("accepting an invite reuses the contact of the same name", async () => {
    const db = fakeDb([
      [/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]],
      [/lower\(full_name\) = lower\(\$1\)/, [{ id: "c-keith" }]],
    ]);
    expect(await handleWebhook(db as any, null, { event: "relation.new", account_id: "acc_1", payload: { id: "ACoK", display_name: "Tzvi Shimon (Keith) Chesler" } })).toBe("accepted");
    expect(db.calls.some((c: any) => /INSERT INTO bi_contacts/.test(c.sql))).toBe(false);
  });

  // BI_SERVER_LI_REPLY_TASK_v1
  it("a reply after the sequence already stopped (they read it first) still makes a task", async () => {
    const db = fakeDb([
      [/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]],
      [/WHERE linkedin_provider_id = \$1/, [{ id: "c-keith" }]],
      [/SELECT full_name, organization_name FROM bi_contacts/, [{ full_name: "Keith Chesler", organization_name: "Hyperion Bank" }]],
      [/SELECT assigned_to FROM bi_li_enrollments/, [{ assigned_to: "andrew" }]],
    ]);
    const task = vi.fn(async () => ({ ok: true }));
    expect(await handleWebhook(db as any, task, { event: "message.new", account_id: "acc_1", payload: { sender_id: "ACoK", text: "Call me" } })).toBe("replied");
    expect(task).toHaveBeenCalledWith("andrew", "Reply on LinkedIn: Keith Chesler (Hyperion Bank)", expect.stringContaining("Call me"));
  });

  // BI_SERVER_LI_REPLY_PHONE_v1
  it("finds a phone number in a reply and saves it when the contact has none", async () => {
    expect(phoneInText("Feel free to call me at 484-447-2530")).toBe("+14844472530");
    expect(phoneInText("(403) 555 0199 anytime")).toBe("+14035550199");
    expect(phoneInText("we lend up to 5,000,000")).toBeNull();
    const db = fakeDb([
      [/FROM bi_li_unipile_accounts WHERE account_id/, [{ user_id: "todd", own_provider_id: "ACoME" }]],
      [/WHERE linkedin_provider_id = \$1/, [{ id: "c-keith" }]],
    ]);
    await handleWebhook(db as any, null, { event: "message.new", account_id: "acc_1", payload: { sender_id: "ACoK", text: "Feel free to call me at 484-447-2530" } });
    expect(db.calls.some((c: any) => /UPDATE bi_contacts SET phone_e164/.test(c.sql) && c.params[1] === "+14844472530")).toBe(true);
  });
});
