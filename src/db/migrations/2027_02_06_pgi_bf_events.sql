-- The delivery ID is stable across leases. Never persist the lease credential.
CREATE TABLE IF NOT EXISTS bi_pgi_bf_events (
 id uuid PRIMARY KEY,
 source text NOT NULL, account text NOT NULL, external_id text NOT NULL, revision text NOT NULL,
 kind text NOT NULL, occurred_at timestamptz NOT NULL, payload jsonb NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now(), contact_id uuid, company_id uuid,
 state text NOT NULL DEFAULT 'review' CHECK(state IN ('review','applied','dismissed')),
 reason text, reviewed_by text, reviewed_at timestamptz,
 UNIQUE(source,account,external_id,revision),
 CHECK(payload->>'silo'='BI')
);
CREATE INDEX IF NOT EXISTS bi_pgi_bf_review ON bi_pgi_bf_events(received_at) WHERE state='review';
CREATE INDEX IF NOT EXISTS bi_pgi_bf_person ON bi_pgi_bf_events(contact_id,occurred_at);
-- Keep historical evidence and independent appointments when a reservation changes.
CREATE OR REPLACE VIEW bi_pgi_bf_bookings AS
 SELECT DISTINCT ON (source,account,external_id) id,source,account,external_id,contact_id,company_id,
 kind,occurred_at,payload->'evidence' AS details
 FROM bi_pgi_bf_events b
 WHERE source IN ('pgi_page','microsoft_bookings') AND state='applied'
 AND NOT EXISTS (SELECT FROM bi_pgi_bf_events n WHERE n.state='applied' AND n.source='pgi_page'
   AND n.kind='updated' AND n.payload->'evidence'->>'previous'=b.external_id AND b.source='pgi_page')
 ORDER BY source,account,external_id,occurred_at DESC,(kind='cancelled') DESC,received_at DESC,id;

CREATE OR REPLACE FUNCTION bi_pgi_blocked(person uuid, medium text, member uuid DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE
 WHEN c.id IS NULL THEN 'missing_contact'
 WHEN medium='sms' AND EXISTS (SELECT FROM bi_sms_opt_outs WHERE phone_e164=c.phone_e164) THEN 'sms_opt_out'
 WHEN medium='email' AND c.email_status IN ('invalid','bounced','suppressed') THEN 'email_unavailable'
 WHEN c.outreach_excluded OR c.outreach_status='not_interested' OR e.lost_at IS NOT NULL OR o.rep_stage='not_interested'
   OR c.marketing_consent_expires_at <= now() THEN 'excluded'
 WHEN o.pgi_control='rep' OR ('rep_managed'=ANY(c.tags) AND o.rep_id IS NULL)
   OR (o.pgi_control='enroll' AND (c.id IS DISTINCT FROM o.contact_id OR medium<>'email'
     OR (member IS NOT NULL AND NOT EXISTS (SELECT FROM bi_flow_members WHERE id=member AND pgi_managed)))) THEN 'rep_managed'
 WHEN EXISTS (SELECT FROM bi_flow_members m WHERE m.contact_id=c.id AND m.stop_reason IN ('replied','identity_review'))
   OR o.rep_stage IN ('meeting_booked','meeting_held','intake_sent','signed_up')
   OR e.replied_at IS NOT NULL OR e.booked_at IS NOT NULL OR e.met_at IS NOT NULL OR e.signed_up_at IS NOT NULL
   OR EXISTS (SELECT FROM bi_li_enrollments l WHERE l.contact_id=c.id AND l.replied_at IS NOT NULL)
   OR EXISTS (SELECT FROM bi_pgi_evidence v WHERE v.verified AND v.kind IN ('opt_out','replied','lead','message_notice','booked','met','signed_up','intake_sent')
      AND (v.contact_id=c.id OR (v.company_id=c.company_id AND v.kind<>'opt_out'))) THEN 'engaged_or_stopped'
 WHEN EXISTS (SELECT FROM bi_suppressions s WHERE (s.contact_id=c.id OR lower(s.email)=lower(c.email)
   OR lower(s.identifier)=lower(c.email) OR s.phone_e164=c.phone_e164)
   AND (coalesce(s.channel,'all') IN ('all',medium) AND s.reason<>'deleted_from_crm' OR s.reason ~* 'unsubscribe|opt_out|complaint|spam')) THEN 'suppressed'
 WHEN EXISTS (SELECT FROM bi_pgi_active a WHERE (a.contact_id=c.id OR a.company_id=c.company_id)
   AND (member IS NULL OR NOT EXISTS(SELECT FROM bi_pgi_active b WHERE b.id=member) OR (a.created_at,a.id)<(SELECT b.created_at,b.id FROM bi_pgi_active b WHERE b.id=member))) THEN 'campaign_active'
 ELSE NULL END
 FROM (SELECT person AS id) p LEFT JOIN bi_contacts c USING(id)
 LEFT JOIN bi_engagement e ON e.contact_id=c.id LEFT JOIN bi_pgi_owners o ON o.company_id=c.company_id
$$;

-- Keep BF state independent of manual bookings and their follow-up triggers.
ALTER TABLE bi_engagement ADD COLUMN IF NOT EXISTS bf_booked_at timestamptz;
ALTER TABLE bi_engagement ADD COLUMN IF NOT EXISTS bf_meeting_at timestamptz;
