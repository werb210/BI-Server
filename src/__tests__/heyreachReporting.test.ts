import { describe, expect, it, vi } from "vitest";
import { canonicalProfile, parsePage, canRead, scopeIds, request } from "../services/heyreach/reporting";

describe("HeyReach reporting", () => {
  it("matches only canonical personal profile identities", () => {
    expect(canonicalProfile("https://linkedin.com/in/Jane-Doe/?trk=1")).toBe("https://www.linkedin.com/in/jane-doe");
    for (const invalid of ["https://linkedin.com.evil.test/in/jane","https://evil.test/in/jane","https://www.linkedin.com/sales/lead/123","https://user@linkedin.com/in/jane","https://linkedin.com/in/jane/foo"]) expect(canonicalProfile(invalid)).toBeNull();
  });
  it("requires BI access as well as BI selection and administrator role", () => {
    const claims={staffUserId:"owner",role:"admin",silo:"BF",silos:["BF","BI"]};
    expect(canRead(claims,"BI")).toBe(true);
    expect(canRead({...claims,silos:["BF"]},"BI")).toBe(false);
    expect(canRead({...claims,role:"staff"},"BI")).toBe(false);
    expect(canRead(claims,"BF")).toBe(false);
  });
  it("scopes access to configured IDs", () => {
    expect(scopeIds("list",{HEYREACH_LIST_IDS:"22,22,0,-4,12.5,3,*,9007199254740992"})).toEqual([22,3]);
  });
  it("treats provider reply state separately from a verified read or registration", () => {
    const r=parsePage({totalCount:2,items:[{linkedInUserProfile:{profileUrl:"https://linkedin.com/in/jane",firstName:"Jane"},leadMessageStatus:"MessageReply",leadConnectionStatus:"ConnectionAccepted",linkedInSenderId:7},{linkedInUserProfile:{profileUrl:"https://evil.test/in/jane"}}]},"campaign");
    expect(r.rawCount).toBe(2);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({message:"MessageReply",connection:"ConnectionAccepted",senderId:"7",lastAction:null});
    expect(r.items[0]).not.toHaveProperty("verified");
  });
  it("keeps provider email candidates distinct; skips malformed addresses", () => {
    const r=parsePage({totalCount:"1",items:[{profileUrl:"https://linkedin.com/in/jane",emailAddress:"not-an-email"}]},"list");
    expect(r.items[0].email).toBeNull();
    expect(r.items[0].message).toBeNull();
  });
  it("uses only the documented read API and never follows redirects",async () => {
    vi.stubEnv("HEYREACH_REPORTING_ENABLED","true");
    vi.stubEnv("HEYREACH_API_KEY","test-key");
    try {
      const fetcher=vi.fn(async()=>new Response(JSON.stringify({items:[],totalCount:0})));
      await request("/list/GetLeadsFromList",{listId:1,offset:0,limit:100},fetcher);
      expect(fetcher).toHaveBeenCalledWith("https://api.heyreach.io/api/public/list/GetLeadsFromList",expect.objectContaining({redirect:"error",headers:{"X-API-KEY":"test-key","Content-Type":"application/json"}}));
    } finally {vi.unstubAllEnvs();}
  });
});
