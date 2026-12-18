import type { Db } from "../pgiRegister/register";

// Reconcile activity from the manual tools in bounded, replayable batches.
// Never infer a substantive response from an enrollment timestamp or an import.
export async function backfillHistory(db: Db) {
  const result = await db.query(`WITH legacy(contact_id,source,channel,account,external_id,kind,at,campaign) AS (
  SELECT a.contact_id,'li_action','linkedin',coalesce(a.done_by,'bi'),a.id::text,
    a.kind||'_'||a.outcome,a.done_at,a.sequence_id::text FROM bi_li_actions a
  UNION ALL SELECT k.contact_id,'li_connection','linkedin',k.user_id,k.contact_id::text,
    'imported',k.imported_at,NULL FROM bi_li_connections k
  UNION ALL SELECT c.id,'li_status','linkedin',coalesce(c.linkedin_status_by,'bi'),c.id::text||':'||c.linkedin_status,
    c.linkedin_status,c.linkedin_status_at,NULL FROM bi_contacts c WHERE c.linkedin_status IS NOT NULL
  UNION ALL SELECT m.contact_id,'flow','email',coalesce(f.reply_to,'bi'),m.id::text||':'||x.kind,
    x.kind,x.at,f.id::text FROM bi_flow_members m JOIN bi_flows f ON f.id=m.flow_id
    CROSS JOIN LATERAL (VALUES ('sent',m.first_sent_at),('opened',m.opened_at)) x(kind,at)
  UNION ALL SELECT e.contact_id,'staff_event','crm','bi',e.id::text,e.kind,e.at,NULL
    FROM bi_engagement_events e WHERE e.evidence_id IS NULL AND e.kind IN ('responded','signed_up','followed_up','lost','no_show')
 ), inserted AS (
  INSERT INTO bi_pgi_evidence(contact_id,company_id,rep_id,source,channel,account,external_id,kind,occurred_at,verified,qualifying,campaign,consent)
  SELECT c.id,c.company_id,o.rep_id,l.source,l.channel,l.account,l.external_id,l.kind,l.at,true,false,l.campaign,
   jsonb_build_object('basis',c.marketing_consent_basis) FROM legacy l JOIN bi_contacts c ON c.id=l.contact_id
   LEFT JOIN bi_pgi_owners o ON o.company_id=c.company_id
   WHERE l.at IS NOT NULL AND NOT EXISTS(SELECT FROM bi_pgi_evidence v
    WHERE (v.source,v.account,v.external_id)=(l.source,l.account,l.external_id))
   ORDER BY l.source,l.account,l.external_id LIMIT 1000 ON CONFLICT DO NOTHING RETURNING *
 ), timeline AS (
  INSERT INTO bi_contact_activity(id,contact_id,actor_name,event_type,outcome,body,meta,occurred_at)
   SELECT gen_random_uuid(),contact_id,'PGI','note',kind,channel||' '||kind,jsonb_build_object('evidence',id),occurred_at
   FROM inserted WHERE channel='linkedin' RETURNING id
 )
 INSERT INTO bi_engagement_events(contact_id,kind,detail,at,evidence_id)
  SELECT contact_id,kind,jsonb_build_object('channel',channel,'source',source),occurred_at,id FROM inserted
  WHERE source<>'staff_event'`);
  return result.rowCount ?? 0;
}
