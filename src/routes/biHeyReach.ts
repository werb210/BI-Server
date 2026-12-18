import { Router } from "express";
import { z } from "zod";
import { pool } from "../db";
import { requireStaffUser } from "../middleware/requireStaffUser";
import { canRead, configured, scopeIds, syncPage, campaignStats, canonicalProfile, reviewReply, importLead, ProviderError } from "../services/heyreach/reporting";

export const heyReachReporting = Router();
heyReachReporting.use(requireStaffUser);
heyReachReporting.use((req,res,next) => {
  res.set("Cache-Control","no-store");
  if (!canRead(req.user,req.header("X-Silo"))) return res.status(403).json({error:"BI administrator access required"});
  next();
});
heyReachReporting.get("/status",(_req,res) => res.json({
  enabled:configured(), listIds:scopeIds("list"), campaignIds:scopeIds("campaign")
}));
const selection = z.object({kind:z.enum(["list","campaign"]),id:z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)});
heyReachReporting.get("/:kind/:id", async (req,res) => {
  const sel=selection.safeParse(req.params);
  if (!sel.success || !scopeIds(sel.data.kind).includes(sel.data.id)) return res.sendStatus(404);
  const offset = z.coerce.number().int().nonnegative().max(1000000).safeParse(req.query.offset ?? 0);
  if (!offset.success) return res.sendStatus(400);
  const {kind,id}=sel.data;
  const [sync, counts, leads] = await Promise.all([
    pool.query("SELECT next_offset,total_count,last_synced_at,last_complete_at FROM bi_heyreach_sync WHERE source_kind=$1 AND source_id=$2",[kind,id]),
    pool.query(`SELECT count(*)::int observed,count(*) FILTER(WHERE match_state='matched' AND contact_id IS NOT NULL)::int matched,
      count(*) FILTER(WHERE message_status='MessageReply')::int replies
      FROM bi_heyreach_observations WHERE source_kind=$1 AND source_id=$2`,[kind,id]),
    pool.query(`SELECT h.profile_url,h.full_name,h.company_name,h.position,h.email_candidate,h.sender_name,
      h.campaign_status,h.connection_status,h.message_status,h.last_action_at,h.contact_id,h.match_state,h.observed_at,
      c.email AS crm_email,c.email_status,c.outreach_owner_id,c.company_id,
      d.path AS route,d.reason AS route_reason,e.opened_at,e.clicked_at,e.replied_at,e.booked_at,
      r.registered_at,r.registered_reason,
      (SELECT max(v.occurred_at) FROM bi_pgi_evidence v WHERE v.contact_id=c.id AND v.channel='website' AND v.verified) AS website_at
      FROM bi_heyreach_observations h LEFT JOIN bi_contacts c ON c.id=h.contact_id
      LEFT JOIN bi_pgi_routes d ON d.contact_id=c.id LEFT JOIN bi_engagement e ON e.contact_id=c.id
      LEFT JOIN bi_pgi_register r ON r.company_id=c.company_id AND r.withdrawn_at IS NULL
      WHERE h.source_kind=$1 AND h.source_id=$2 ORDER BY h.profile_url LIMIT 50 OFFSET $3`,[kind,id,offset.data])
  ]);
  res.json({sync:sync.rows[0] ?? null,counts:counts.rows[0],leads:leads.rows});
});
heyReachReporting.post("/:kind/:id/sync", async (req,res) => {
  const sel=selection.safeParse(req.params);
  if (!sel.success || !scopeIds(sel.data.kind).includes(sel.data.id)) return res.sendStatus(404);
  try { res.json(await syncPage(pool,sel.data.kind,sel.data.id)); }
  catch(err) { res.status(err instanceof ProviderError && err.status===429 ? 429 : 502).json({error:err instanceof ProviderError ? err.message : "HeyReach sync failed; existing local records were retained"}); }
});
heyReachReporting.get("/campaign/:id/stats", async (req,res) => {
  const id=z.coerce.number().int().positive().safeParse(req.params.id);
  if (!id.success || !scopeIds("campaign").includes(id.data)) return res.sendStatus(404);
  try { res.json(await campaignStats(id.data)); }
  catch(err) { res.status(err instanceof ProviderError && err.status===429 ? 429 : 502).json({error:err instanceof ProviderError ? err.message : "HeyReach analytics unavailable"}); }
});
heyReachReporting.post("/campaign/:id/verify-reply", async (req,res) => {
  const id=z.coerce.number().int().positive().safeParse(req.params.id);
  if (!configured() || !id.success || !scopeIds("campaign").includes(id.data)) return res.sendStatus(404);
  const value=z.strictObject({profile:z.string().max(500),actualReplyAt:z.iso.datetime({offset:true}).refine(s=>Date.parse(s)<=Date.now()),substantiveReplyConfirmed:z.literal(true)}).safeParse(req.body);
  const profile=value.success ? canonicalProfile(value.data.profile) : null;
  if (!value.success || !profile) return res.sendStatus(400);
  const result=await reviewReply(pool,id.data,profile,value.data.actualReplyAt,String((req.user as Record<string,unknown>).staffUserId));
  if(result==="unmatched") return res.status(409).json({error:"Reply or exact CRM identity no longer matches"});
  res.json({result});
});

heyReachReporting.post("/:kind/:id/import", async (req,res) => {
  const sel=selection.safeParse(req.params);
  if (!configured() || !sel.success || !scopeIds(sel.data.kind).includes(sel.data.id)) return res.sendStatus(404);
  const payload=z.strictObject({profile:z.string().max(500)}).safeParse(req.body);
  const profile=payload.success ? canonicalProfile(payload.data.profile) : null;
  if (!profile) return res.sendStatus(400);
  const result=await importLead(pool,sel.data.kind,sel.data.id,profile);
  if(result.status!=="matched") return res.status(409).json({error:"Contact requires identity review in the existing CRM"});
  res.json(result);
});
