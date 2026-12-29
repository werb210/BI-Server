import { describe, expect, it, vi } from "vitest";
import { packToken, readPackToken, parseRange, recordPing, packUrl } from "../pack";
import { fillWording } from "../../linkedin/connectQueue";

const C = "11111111-1111-4111-8111-111111111111";
describe("BI_SERVER_PGI_PACK_v1", () => {
  it("signs the link and refuses an edited one", () => {
    const t = packToken(C, "u1", "li");
    expect(readPackToken(t)).toEqual({ contactId: C, senderId: "u1", channel: "li" });
    expect(readPackToken(t.replace(C, "22222222-2222-4222-8222-222222222222"))).toBeNull();
    expect(readPackToken(t.replace(".li.", ".em."))).toBeNull();
    expect(readPackToken("nonsense")).toBeNull();
    expect(packUrl(C)).toMatch(/^https:\/\/www\.boreal\.insure\/pack\?t=/);
  });
  it("reads byte ranges for video", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=900-", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=2000-", 1000)).toBeNull();
  });
  it("refuses a ping without a valid link or session", async () => {
    const db = { query: vi.fn(async () => ({ rows: [] })) };
    expect((await recordPing(db, { token: "x", session: "abcdefgh12" })).error).toBe("bad_link");
    expect((await recordPing(db, { token: packToken(C), session: "x" })).error).toBe("bad_session");
    expect(db.query).not.toHaveBeenCalled();
  });
  it("fills {pack_link} in LinkedIn wording", () => {
    const out = fillWording("Here it is: {pack_link}", { first_name: "Pat", contact_id: C, my_id: "u1" });
    expect(readPackToken(out.split("t=")[1])).toEqual({ contactId: C, senderId: "u1", channel: "li" });
  });
});
