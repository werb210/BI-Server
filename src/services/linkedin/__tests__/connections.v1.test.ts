// BI_SERVER_LI_CONNECTIONS_v1 - importing a LinkedIn connections export.
import { describe, expect, it } from "vitest";
import { connectedDate, importConnections } from "../connections";

function fakeDb(existing: Record<string, string> = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return { calls, query: async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("FROM bi_companies")) return { rows: [] };
    if (sql.includes("INSERT INTO bi_companies")) return { rows: [{ id: "co1" }] };
    if (sql.includes("WHERE lower(rtrim(linkedin_url")) return { rows: existing[String(params[0])] ? [{ id: existing[String(params[0])] }] : [] };
    if (sql.includes("WHERE lower(email)")) return { rows: [] };
    if (sql.includes("WHERE lower(btrim(full_name))")) return { rows: [] };
    if (sql.includes("INSERT INTO bi_contacts")) return { rows: [{ id: "new1" }] };
    return { rows: [], rowCount: 1 };
  } };
}

describe("LinkedIn connections import", () => {
  it("adds new people tagged as a connection (lenders tagged too), updates known ones, remembers they are mine", async () => {
    const db = fakeDb({ "https://www.linkedin.com/in/known/": "old1" });
    const out = await importConnections(db as any, [
      { first_name: "Jane", last_name: "Doe", url: "https://www.linkedin.com/in/jane", company: "First Bank", position: "VP", connected_on: "12 Dec 2026" },
      { first_name: "Known", last_name: "Person", url: "https://www.linkedin.com/in/known", company: "Acme" },
      { first_name: "", last_name: "", url: "" },
    ], { id: "u-todd" });
    expect(out).toMatchObject({ read: 2, added: 1, updated: 1, skipped: 1 });
    const ins = db.calls.find((c) => c.sql.includes("INSERT INTO bi_contacts"))!;
    expect(ins.params[8]).toEqual(["linkedin_connection", "lender"]);
    const mine = db.calls.filter((c) => c.sql.includes("INSERT INTO bi_li_connections"));
    expect(mine.map((c) => c.params[0])).toEqual(["u-todd", "u-todd"]);
    expect(mine[0]!.params[2]).toBe("2026-12-12");
  });
  it("reads LinkedIn's date format", () => {
    expect(connectedDate("05 Mar 2019")).toBe("2019-03-05");
    expect(connectedDate("")).toBeNull();
  });
});
