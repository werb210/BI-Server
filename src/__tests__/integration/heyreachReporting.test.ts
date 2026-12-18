import { afterAll,afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { pool } from "../../db";
import { resetDb, seedCompany, seedContact } from "../../test-support/integrationDb";
import { syncPage, importLead, reviewReply } from "../../services/heyreach/reporting";
const rows=async(sql:string,args:unknown[]=[]) => (await pool.query(sql,args)).rows;
const profile="https://www.linkedin.com/in/synthetic-heyreach-test";
const unmatched="https://www.linkedin.com/in/heyreach-new-prospect";
const cleanup=async()=>{
  await resetDb();
  await pool.query("TRUNCATE bi_heyreach_observations,bi_heyreach_sync,bi_pgi_evidence,bi_pgi_register,bi_pgi_outbox,bi_engagement,bi_suppressions CASCADE");
};
describe.skipIf(!process.env.DATABASE_URL)("HeyReach real database integration",()=>{
  let contactId:string;
  let firmId:string;
  beforeEach(async()=>{
    await cleanup();
    firmId=(await seedCompany({legal_name:"Synthetic Bank"})).id;
    contactId=(await seedContact(firmId,{email:"heyreach-test@bank.test"})).id;
    await rows("UPDATE bi_contacts SET linkedin_url=$1,tags='{bank}' WHERE id=$2",[profile+"/?source=test",contactId]);
    vi.stubEnv("HEYREACH_REPORTING_ENABLED","true");
    vi.stubEnv("HEYREACH_API_KEY","synthetic");
    vi.stubEnv("HEYREACH_CAMPAIGN_IDS","11");
    vi.stubEnv("HEYREACH_LIST_IDS","12");
    vi.stubGlobal("fetch",vi.fn(async (url:string)=>{
      if(url.endsWith("/campaign/GetLeadsFromCampaign"))return Response.json({totalCount:1,items:[{
        linkedInUserProfile:{profileUrl:profile,firstName:"Synthetic",lastName:"Existing"},
        linkedInSenderId:5,leadCampaignStatus:"Finished",leadConnectionStatus:"ConnectionAccepted",leadMessageStatus:"MessageReply"
      }]});
      return Response.json({totalCount:1,items:[{profileUrl:unmatched,firstName:"Synthetic",lastName:"New",companyName:"Unverified Company",emailAddress:"new@company.test"}]});
    }));
  });
  afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
  afterAll(async()=>{await cleanup();await pool.end();});
  it("matches an existing profile, records observed states once, and never registers before review",async()=>{
    expect(await syncPage(pool,"campaign",11)).toMatchObject({complete:true,observed:1});
    await syncPage(pool,"campaign",11);
    expect(await rows("SELECT contact_id,match_state,message_status FROM bi_heyreach_observations")).toEqual([
      {contact_id:contactId,match_state:"matched",message_status:"MessageReply"}
    ]);
    expect(await rows("SELECT outcome FROM bi_contact_activity WHERE contact_id=$1 AND outcome LIKE 'heyreach_%'",[contactId])).toHaveLength(2);
    expect(await rows("SELECT company_id FROM bi_pgi_register WHERE company_id=$1",[firmId])).toHaveLength(0);
    const when=new Date(Date.now()-1000).toISOString();
    expect(await reviewReply(pool,11,profile,when,"synthetic-admin")).toBe("recorded");
    expect(await reviewReply(pool,11,profile,when,"synthetic-admin")).toBe("duplicate");
    expect(await rows("SELECT registered_reason FROM bi_pgi_register WHERE company_id=$1",[firmId])).toEqual([{registered_reason:"replied on LinkedIn"}]);
  });
  it("creates only an excluded prospect, preserves candidate email and deduplicates import",async()=>{
    await syncPage(pool,"list",12);
    const a=await importLead(pool,"list",12,unmatched);
    const b=await importLead(pool,"list",12,unmatched);
    expect(a).toEqual(b);
    expect(a.status).toBe("matched");
    expect(await rows("SELECT email,company_id,outreach_excluded,linkedin_url FROM bi_contacts WHERE id=$1",[a.contactId]))
      .toEqual([{email:null,company_id:null,outreach_excluded:true,linkedin_url:unmatched}]);
    expect(await rows("SELECT email_candidate FROM bi_heyreach_observations WHERE profile_url=$1",[unmatched])).toEqual([{email_candidate:"new@company.test"}]);
    expect(await rows("SELECT company_id FROM bi_pgi_register")).toHaveLength(0);
  });
  it("rejects unrelated campaigns and keeps prior observations on provider errors",async()=>{
    await syncPage(pool,"campaign",11);
    await expect(syncPage(pool,"campaign",999)).rejects.toThrow("403");
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(null,{status:429})));
    await expect(syncPage(pool,"campaign",11)).rejects.toThrow("429");
    expect(await rows("SELECT profile_url FROM bi_heyreach_observations")).toEqual([{profile_url:profile}]);
  });
});
