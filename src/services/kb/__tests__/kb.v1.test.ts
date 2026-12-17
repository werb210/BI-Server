// BI_SERVER_PGI_KB_v1 - the PGI knowledge base: asking, the 20-minute email, reading the reply, approving.
import { describe, expect, it, vi } from "vitest";
import { approve, askProblems, batchEmail, guessCategory, runBatch, splitNumbered, takeReply, topOfReply } from "../kb";

function fakeDb(answer: (sql: string, p: unknown[]) => any[] | undefined) {
  const calls: Array<{ sql: string; p: unknown[] }> = [];
  return { calls, query: vi.fn(async (sql: string, p: unknown[] = []) => { calls.push({ sql, p }); return { rows: answer(sql, p) ?? [], rowCount: 1 }; }) };
}

describe("asking", () => {
  it("needs a real question and who is asking; notify needs an email", () => {
    expect(askProblems({ question: "cost?", role: "bank" })).toContain("Please write your question in a full sentence.");
    expect(askProblems({ question: "What does the policy cost each year?", role: "" })).toContain("Please choose who you are.");
    expect(askProblems({ question: "What does the policy cost each year?", role: "bank", notify: true })).toContain("Add your email address so we can tell you when it is answered.");
    expect(askProblems({ question: "What does the policy cost each year?", role: "lender", email: "a@b.co", notify: true })).toEqual([]);
  });
  it("guesses a category from the words", () => {
    expect(guessCategory("Does this work with SBA 7(a) loans?")).toBe("sba");
    expect(guessCategory("How are claims paid?")).toBe("claims");
    expect(guessCategory("What is the premium?")).toBe("cost");
  });
});

describe("the email to PGI America", () => {
  it("numbers the questions, says who asked (never a name) and carries the code", () => {
    const m = batchEmail("A1B2C3", [{ question: "How are claims paid?", role: "bank" }, { question: "Can I cancel?", role: "business_owner", follow_up_note: "Please add the refund period." }]);
    expect(m.subject).toBe("2 new PGI questions from boreal.insure [PGI-Q A1B2C3]");
    expect(m.text).toContain("Q1: How are claims paid?");
    expect(m.text).toContain("(asked by a bank)");
    expect(m.text).toContain("Q2: Can I cancel?");
    expect(m.text).toContain("Follow-up from Boreal: Please add the refund period.");
    expect(m.text).toContain("This offer is void where prohibited.");
  });
  it("sends waiting questions in one email with copies, then marks them sent", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("FROM bi_kb_settings")) return [{ enabled: true, to_address: "pgi@example.com", cc_address: "one@example.com, two@example.com", reply_to: "one@example.com", answers_to: null }];
      if (sql.includes("WHERE status = 'new'")) return [{ id: "q1", question: "How are claims paid?", role: "bank" }];
      if (sql.includes("INSERT INTO bi_kb_batches")) return [{ id: "b1" }];
    });
    const mail = vi.fn(async () => undefined);
    expect(await runBatch(db, mail)).toEqual({ sent: 1 });
    expect(mail).toHaveBeenCalledTimes(1);
    const m = (mail.mock.calls[0] as any)[0];
    expect(m.to).toBe("pgi@example.com");
    expect(m.cc).toEqual(["one@example.com", "two@example.com"]);
    expect(m.replyTo).toBe("one@example.com");
    expect(db.calls.some((c) => c.sql.includes("SET status = 'sent'") && c.p[0] === "q1")).toBe(true);
  });
  it("sends nothing when no question is waiting", async () => {
    const db = fakeDb((sql) => (sql.includes("FROM bi_kb_settings") ? [{ enabled: true, to_address: "pgi@example.com" }] : []));
    const mail = vi.fn();
    expect(await runBatch(db, mail)).toEqual({ sent: 0 });
    expect(mail).not.toHaveBeenCalled();
  });
});

describe("reading the reply", () => {
  const known = new Map([[1, "How are claims paid?"], [2, "Can I cancel?"]]);
  it("answers numbered at the top of the reply", () => {
    const body = "Q1: After the insolvency concludes.\nQ2 - Yes, with a pro-rata refund.\n\nFrom: Boreal\nQ1: How are claims paid?";
    const a = splitNumbered(topOfReply(body), known);
    expect(a.get(1)).toBe("After the insolvency concludes.");
    expect(a.get(2)).toBe("Yes, with a pro-rata refund.");
  });
  it("answers written under the quoted questions", () => {
    const body = "See below.\n\nFrom: Boreal Risk Management\nSubject: x\n\nQ1: How are claims paid?\n(asked by a bank)\nA: Paid to the guarantor.\n\nQ2: Can I cancel?\n(asked by a business owner)\nA: Yes.\n\nBoreal Risk Management\nThis offer is void where prohibited.";
    expect(splitNumbered(topOfReply(body), known).size).toBe(0);
    const a = splitNumbered(body, known);
    expect(a.get(1)).toBe("Paid to the guarantor.");
    expect(a.get(2)).toBe("Yes.");
  });
  it("files the answers for review against the right batch", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("FROM bi_kb_batches WHERE code")) return [{ id: "b1" }];
      if (sql.includes("FROM bi_kb_questions WHERE batch_id")) return [{ id: "q1", question: "How are claims paid?", batch_number: 1 }];
    });
    const r = await takeReply(db, { subject: "RE: 1 new PGI question from boreal.insure [PGI-Q A1B2C3]", body: "Paid to the guarantor after the insolvency.\n\nFrom: Boreal", at: new Date() });
    expect(r).toEqual({ batch: "A1B2C3", answered: 1 });
    expect(db.calls.find((c) => c.sql.includes("SET status = 'answered'"))?.p[1]).toBe("Paid to the guarantor after the insolvency.");
  });
  it("ignores mail without the code", async () => {
    const db = fakeDb(() => []);
    expect(await takeReply(db, { subject: "Re: hello", body: "x", at: new Date() })).toEqual({ batch: null, answered: 0 });
  });
});

describe("approving", () => {
  it("publishes, emails the asker who asked to hear back, and the field rep", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("SET status = 'approved'")) return [{ id: "q1", question: "How are claims paid?", answer: "To the guarantor.", role: "bank", notify: true, asker_email: "asker@example.com", asker_name: "Sam Lee", notified_at: null, contact_id: "c1" }];
      if (sql.includes("FROM bi_kb_settings")) return [{ answers_to: "rep@example.com" }];
    });
    const mail = vi.fn(async () => undefined);
    await approve(db, mail, "q1", "Todd", { answer: "To the guarantor." });
    const to = mail.mock.calls.map((c: any) => c[0].to);
    expect(to).toEqual(["asker@example.com", "rep@example.com"]);
    expect((mail.mock.calls[0] as any)[0].text).toContain("Hi Sam,");
    expect(db.calls.some((c) => c.sql.includes("SET notified_at = now()"))).toBe(true);
  });
  it("does not email a business owner (PGicover answers borrowers)", async () => {
    const db = fakeDb((sql) => {
      if (sql.includes("SET status = 'approved'")) return [{ id: "q1", question: "Q", answer: "A.", role: "business_owner", notify: true, asker_email: "owner@example.com", notified_at: null }];
      if (sql.includes("FROM bi_kb_settings")) return [{ answers_to: null }];
    });
    const mail = vi.fn(async () => undefined);
    await approve(db, mail, "q1", "Todd", { answer: "A." });
    expect(mail).not.toHaveBeenCalled();
  });
});
