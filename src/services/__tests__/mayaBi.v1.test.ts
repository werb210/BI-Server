// BI_SERVER_MAYA_BI_v1
import { describe, expect, it } from "vitest";
import { cleanOpening, openingLine, saveConversationCheck, siteText } from "../mayaBi";

describe("opening lines", () => {
  it("drops empty, salesy or made-up looking lines", () => {
    expect(cleanOpening("NONE")).toBe("");
    expect(cleanOpening("Great to see your bank grow!")).toBe("");
    expect(cleanOpening("Our insurance protects owners.")).toBe("");
    expect(cleanOpening('"I saw First Valley is expanding SBA lending across central Montana."')).toBe("I saw First Valley is expanding SBA lending across central Montana.");
  });

  it("researches once and keeps the line", async () => {
    const writes: unknown[][] = [];
    const db = { query: async (sql: string, p: unknown[] = []) => {
      if (sql.includes("SELECT c.opening_line")) return { rows: [{ title: "SVP Commercial Lending", organization_name: "First Valley Bank", email: "a@firstvalley.com" }] };
      if (sql.startsWith("UPDATE bi_contacts")) writes.push(p);
      return { rows: [] };
    } };
    const fetcher = (async () => new Response("<html><body><h1>SBA loans across Montana</h1></body></html>", { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    let asked = "";
    const line = await openingLine(db, "11111111-1111-1111-1111-111111111111", { fetcher, ask: async (_s, u) => { asked = u; return "As an SBA lender across Montana, your borrowers often sign personal guarantees."; } });
    expect(asked).toMatch(/SBA loans across Montana/);
    expect(line).toMatch(/^As an SBA lender/);
    expect(writes).toHaveLength(1);
  });

  it("never fetches private addresses", async () => {
    let called = false;
    const fetcher = (async () => { called = true; return new Response(""); }) as unknown as typeof fetch;
    expect(await siteText("http://192.168.1.1", fetcher)).toBe("");
    expect(await siteText("localhost", fetcher)).toBe("");
    expect(called).toBe(false);
  });
});

describe("call checks from BF", () => {
  it("validates what it stores", async () => {
    const db = { query: async () => ({ rows: [{ id: "k" }], rowCount: 1 }) };
    expect(await saveConversationCheck(db, { application_id: "nope", source: "call", source_id: "t" })).toBe(false);
    expect(await saveConversationCheck(db, { application_id: "11111111-1111-1111-1111-111111111111", source: "call", source_id: "t", flags: [] })).toBe(true);
  });
});
