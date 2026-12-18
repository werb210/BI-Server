import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction, appendActivity, digest } from "../acquisition/events";
import { workersEnabled } from "../../workers/workersSwitch";

export type SourceKind = "list" | "campaign";
const endpoint = "https://api.heyreach.io/api/public";
export const scopeIds = (kind: SourceKind, env = process.env) =>
  [...new Set((env[kind === "list" ? "HEYREACH_LIST_IDS" : "HEYREACH_CAMPAIGN_IDS"] || "").split(",")
    .map(s => s.trim()).filter(s => /^[1-9][0-9]*$/.test(s)).map(Number).filter(Number.isSafeInteger))].slice(0, 20);
export const configured = () => process.env.HEYREACH_REPORTING_ENABLED === "true" && !!process.env.HEYREACH_API_KEY;
export function canRead(claims: unknown, requestedSilo: string | undefined) {
  if (!claims || typeof claims !== "object" || requestedSilo !== "BI") return false;
  const c = claims as Record<string, unknown>;
  return !!c.staffUserId && ["admin","owner"].includes(String(c.role).toLowerCase()) &&
    (c.silo === "BI" || (Array.isArray(c.silos) && c.silos.includes("BI")));
}

const clean = (v: unknown, max = 160) => typeof v === "string" ? v.trim().slice(0,max) : "";
export function canonicalProfile(v: unknown) {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    const url = new URL(v.trim());
    if (!["https:", "http:"].includes(url.protocol) || !["linkedin.com","www.linkedin.com"].includes(url.hostname) ||
      url.username || url.password || url.port) return null;
    const slug = /^\/in\/([a-z0-9_%\-]+)\/?$/i.exec(url.pathname)?.[1];
    if (!slug) return null;
    return "https://www.linkedin.com/in/" + slug.toLowerCase();
  } catch { return null; }
}
const rowSchema = z.object({
  profileUrl: z.string().nullish(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  companyName: z.string().nullish(),
  position: z.string().nullish(),
  emailAddress: z.string().nullish(),
});
const campaignRow = z.object({
  linkedInUserProfile: rowSchema,
  linkedInSenderId: z.number().int().nullish(),
  linkedInSenderFullName: z.string().nullish(),
  leadCampaignStatus: z.enum(["Pending","InSequence","Finished","Paused","Failed"]).nullish(),
  leadConnectionStatus: z.enum(["None","ConnectionSent","ConnectionAccepted"]).nullish(),
  leadMessageStatus: z.enum(["None","MessageSent","MessageReply"]).nullish(),
  lastActionTime: z.string().nullish(),
});
const page = z.object({ totalCount: z.coerce.number().int().nonnegative().max(1000000), items: z.array(z.unknown()).max(1000) });
export function parsePage(raw: unknown, kind: SourceKind) {
  const result = page.parse(raw);
  const items = result.items.flatMap(value => {
    const campaign = kind === "campaign" ? campaignRow.parse(value) : null;
    const p = campaign ? campaign.linkedInUserProfile : rowSchema.parse(value);
    const profile = canonicalProfile(p.profileUrl);
    if (!profile) return [];
    const email = clean(p.emailAddress,254).toLowerCase();
    const time = campaign?.lastActionTime;
    return [{
      profile, name: [clean(p.firstName),clean(p.lastName)].filter(Boolean).join(" "),
      company: clean(p.companyName) || null, position: clean(p.position) || null,
      email: z.email().safeParse(email).success ? email : null,
      senderId: campaign?.linkedInSenderId == null ? null : String(campaign.linkedInSenderId),
      sender: clean(campaign?.linkedInSenderFullName) || null,
      campaign: campaign?.leadCampaignStatus ?? null, connection: campaign?.leadConnectionStatus ?? null,
      message: campaign?.leadMessageStatus ?? null,
      lastAction: time && Number.isFinite(Date.parse(time)) && Date.parse(time) <= Date.now() ? new Date(time).toISOString() : null,
    }];
  });
  return { total: result.totalCount, rawCount: result.items.length, items };
}
const statsSchema = z.object({
  overallStats: z.array(z.object({
    campaignId: z.number().int(), campaignName: z.string(),
    profileViews: z.number().int().nonnegative(), connectionsSent: z.number().int().nonnegative(),
    connectionsAccepted: z.number().int().nonnegative(), messagesSent: z.number().int().nonnegative(),
    totalMessageReplies: z.number().int().nonnegative(),
  })),
});
type Fetcher = typeof fetch;
export class ProviderError extends Error {
  constructor(public readonly status: number) { super("HeyReach request failed (" + status + ")"); }
}
export async function request(path: "/list/GetLeadsFromList" | "/campaign/GetLeadsFromCampaign" | "/stats/GetOverallStatsByCampaign",
  body: object, fetcher: Fetcher = fetch) {
  if (!configured()) throw new ProviderError(503);
  const res = await fetcher(endpoint + path, {
    method: "POST", headers: { "X-API-KEY": process.env.HEYREACH_API_KEY!, "Content-Type": "application/json" },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new ProviderError(res.status);
  return await res.json() as unknown;
}
export async function campaignStats(id: number) {
  const end = new Date();
  const start = new Date(end.getTime() - 30 * 86400000);
  const result = statsSchema.parse(await request("/stats/GetOverallStatsByCampaign",
    { accountIds: [], campaignIds: [id], startDate: start.toISOString(), endDate: end.toISOString() }));
  return { start: start.toISOString(), end: end.toISOString(), stats: result.overallStats.filter(s => s.campaignId === id) };
}
type Lead = ReturnType<typeof parsePage>["items"][number];
async function matchProfile(db: PoolClient, profile: string) {
  const slug = profile.slice("https://www.linkedin.com/in/".length);
  const found = await db.query<{ id: string; linkedin_url: string; company_id: string | null }>(
    "SELECT id,linkedin_url,company_id FROM bi_contacts WHERE lower(split_part(split_part(linkedin_url,'?',1),'#',1)) IN ($1,$2,$3,$4,$5,$6,$7,$8) LIMIT 3",
    ["https://www.linkedin.com/in/"+slug,"https://www.linkedin.com/in/"+slug+"/",
     "https://linkedin.com/in/"+slug,"https://linkedin.com/in/"+slug+"/",
     "http://www.linkedin.com/in/"+slug,"http://www.linkedin.com/in/"+slug+"/",
     "http://linkedin.com/in/"+slug,"http://linkedin.com/in/"+slug+"/"]);
  const exact = found.rows.filter(r => canonicalProfile(r.linkedin_url) === profile);
  return { state: exact.length > 1 ? "ambiguous" : exact.length ? "matched" : "unmatched", contact: exact.length === 1 ? exact[0] : null };
}
async function save(db: PoolClient, kind: SourceKind, id: number, p: Lead) {
  const match = await matchProfile(db, p.profile);
  const previous = (await db.query(
    "SELECT contact_id,connection_status,message_status FROM bi_heyreach_observations WHERE source_kind=$1 AND source_id=$2 AND profile_url=$3",
    [kind,id,p.profile])).rows[0];
  await db.query(`INSERT INTO bi_heyreach_observations(source_kind,source_id,profile_url,full_name,company_name,position,email_candidate,sender_id,sender_name,campaign_status,connection_status,message_status,last_action_at,contact_id,match_state)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
    ON CONFLICT(source_kind,source_id,profile_url) DO UPDATE SET full_name=EXCLUDED.full_name,company_name=EXCLUDED.company_name,
      position=EXCLUDED.position,email_candidate=EXCLUDED.email_candidate,sender_id=EXCLUDED.sender_id,sender_name=EXCLUDED.sender_name,
      campaign_status=EXCLUDED.campaign_status,connection_status=EXCLUDED.connection_status,message_status=EXCLUDED.message_status,
      last_action_at=EXCLUDED.last_action_at,contact_id=EXCLUDED.contact_id,match_state=EXCLUDED.match_state,observed_at=now()`,
    [kind,id,p.profile,p.name,p.company,p.position,p.email,p.senderId,p.sender,p.campaign,p.connection,p.message,p.lastAction,match.contact?.id ?? null,match.state]);
  if (kind !== "campaign" || !match.contact) return;
  // These are observed provider states, NOT verified engagement evidence or event timestamps.
  for (const [field, value] of [["connection_status",p.connection],["message_status",p.message]] as const) {
    if (!value || value === "None" || (previous?.contact_id === match.contact.id && previous[field] === value)) continue;
    await db.query(`INSERT INTO bi_contact_activity(id,contact_id,actor_name,event_type,outcome,body,meta,occurred_at)
      VALUES(gen_random_uuid(),$1,'HeyReach','note',$2,$3,$4,now())`,
      [match.contact.id,"heyreach_"+value,"HeyReach observed: "+value,{source:"heyreach",campaignId:id,senderId:p.senderId,providerLastActionAt:p.lastAction}]);
  }
}
export async function syncPage(pool: Pool, kind: SourceKind, id: number) {
  if (!configured() || !scopeIds(kind).includes(id)) throw new ProviderError(403);
  return transaction(pool, async db => {
    const lock = await db.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked", ["heyreach-"+kind+"-"+id]);
    if (!lock.rows[0]?.locked) return { busy: true };
    const prior = (await db.query("SELECT next_offset FROM bi_heyreach_sync WHERE source_kind=$1 AND source_id=$2",[kind,id])).rows[0];
    const offset: number = prior?.next_offset ?? 0;
    const limit = 100;
    const raw = await request(kind === "list" ? "/list/GetLeadsFromList" : "/campaign/GetLeadsFromCampaign",
      kind === "list" ? {listId:id,offset,limit,keyword:""} : {campaignId:id,offset,limit});
    const data = parsePage(raw,kind);
    const unique = new Map(data.items.map(p => [p.profile,p]));
    for (const p of unique.values()) await save(db,kind,id,p);
    const nextOffset = offset + data.rawCount;
    const complete = data.rawCount === 0 || nextOffset >= data.total;
    await db.query(`INSERT INTO bi_heyreach_sync(source_kind,source_id,next_offset,total_count,last_synced_at,last_complete_at)
      VALUES($1,$2,$3,$4,now(),CASE WHEN $5 THEN now() ELSE NULL END)
      ON CONFLICT(source_kind,source_id) DO UPDATE SET next_offset=EXCLUDED.next_offset,total_count=EXCLUDED.total_count,
      last_synced_at=now(),last_complete_at=coalesce(EXCLUDED.last_complete_at,bi_heyreach_sync.last_complete_at)`,
      [kind,id,complete ? 0 : nextOffset,data.total,complete]);
    return {busy:false,observed:unique.size,skipped:data.rawCount-unique.size,total:data.total,nextOffset:complete?0:nextOffset,complete};
  });
}
// A verified substantive reply may qualify; a sent message, invitation, or provider status alone never does.
export async function reviewReply(pool: Pool, id: number, profile: string, at: string, actor: string) {
  return transaction(pool,async db => {
    const row = (await db.query(`SELECT contact_id,message_status,sender_id FROM bi_heyreach_observations
      WHERE source_kind='campaign' AND source_id=$1 AND profile_url=$2 FOR UPDATE`,[id,profile])).rows[0];
    const match = await matchProfile(db,profile);
    if (!row || row.message_status !== "MessageReply" || !row.contact_id || !match.contact?.company_id ||
        row.contact_id !== match.contact.id) return "unmatched";
    return appendActivity(db,{source:"linkedin_heyreach",channel:"linkedin",account:row.sender_id ?? "unknown",
      externalId:digest(id+":"+profile+":substantive-reply"),occurredAt:at,contactId:match.contact.id,companyId:match.contact.company_id,
      kind:"replied",verified:true,reason:"replied on LinkedIn",campaign:String(id),audit:{reviewedBy:actor,source:"HeyReach",manualSubstantiveReview:true}});
  });
}
// Explicit intake creates an excluded CRM prospect for subsequent firm/permission review.
export async function importLead(pool: Pool, kind: SourceKind, id: number, profile: string) {
  return transaction(pool,async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",["heyreach-profile-"+profile]);
    const row = (await db.query(`SELECT full_name,company_name,position FROM bi_heyreach_observations
      WHERE source_kind=$1 AND source_id=$2 AND profile_url=$3 FOR UPDATE`,[kind,id,profile])).rows[0];
    if (!row || !row.full_name) return {status:"unmatched"};
    const match = await matchProfile(db,profile);
    if (match.state === "ambiguous") return {status:"ambiguous"};
    let contactId=match.contact?.id;
    if (!contactId) {
      const sameName=await db.query("SELECT id FROM bi_contacts WHERE lower(trim(full_name))=lower(trim($1)) LIMIT 1",[row.full_name]);
      if (sameName.rowCount) return {status:"name_review"};
      const created=await db.query<{id:string}>(`INSERT INTO bi_contacts(company_id,full_name,organization_name,title,linkedin_url,tags,source_first,outreach_status,outreach_excluded)
        VALUES(NULL,$1,$2,$3,$4,ARRAY['heyreach']::text[],'heyreach','cold',true) RETURNING id`,
        [row.full_name,row.company_name,row.position,profile]);
      contactId=created.rows[0].id;
    }
    await db.query("UPDATE bi_heyreach_observations SET contact_id=$1,match_state='matched' WHERE profile_url=$2",[contactId,profile]);
    return {status:"matched",contactId};
  });
}

export function startHeyReachReporting(pool: Pool) {
  if (!configured() || !workersEnabled()) return;
  let busy = false;
  const tick = async () => {
    if (busy || !configured() || !workersEnabled()) return;
    busy = true;
    try {
      for (const kind of ["list","campaign"] as const) {
        for (const id of scopeIds(kind)) {
          try { await syncPage(pool,kind,id); } catch { console.warn("HeyReach reporting sync failed",kind,id); }
        }
      }
    } finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, 5 * 60 * 1000);
  timer.unref();
}
