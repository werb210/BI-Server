-- Additive. No historical registrations, sends, tasks, agreements or credits are rewritten.
CREATE TABLE IF NOT EXISTS bi_pgi_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid, contact_id uuid, rep_id uuid,
  source text NOT NULL, channel text NOT NULL, account text NOT NULL,
  external_id text NOT NULL, kind text NOT NULL, reason text,
  occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  verified boolean NOT NULL, qualifying boolean NOT NULL,
  campaign text, message_id text, consent jsonb NOT NULL DEFAULT '{}', audit jsonb NOT NULL DEFAULT '{}',
  UNIQUE(source, account, external_id),
  CHECK (NOT qualifying OR (verified AND company_id IS NOT NULL AND reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS bi_pgi_evidence_firm ON bi_pgi_evidence(company_id,occurred_at,id) WHERE qualifying;
CREATE INDEX IF NOT EXISTS bi_pgi_evidence_person ON bi_pgi_evidence(contact_id,kind);
ALTER TABLE bi_pgi_register ADD COLUMN IF NOT EXISTS evidence_id uuid REFERENCES bi_pgi_evidence(id);
ALTER TABLE bi_engagement_events ADD COLUMN IF NOT EXISTS evidence_id uuid UNIQUE REFERENCES bi_pgi_evidence(id);
ALTER TABLE bi_li_actions ADD COLUMN IF NOT EXISTS substantive boolean NOT NULL DEFAULT false;
ALTER TABLE bi_field_contacts ADD COLUMN IF NOT EXISTS pgi_control text NOT NULL DEFAULT 'rep'
  CHECK (pgi_control IN ('rep','enroll','handoff'));
ALTER TABLE bi_flow_members ADD COLUMN IF NOT EXISTS pgi_managed boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS bi_pgi_artifacts (
 id uuid PRIMARY KEY, week_key text UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
 company_ids uuid[] NOT NULL, workbook bytea NOT NULL, sha256 text NOT NULL, envelope jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS bi_pgi_deliveries (
 artifact_id uuid NOT NULL REFERENCES bi_pgi_artifacts(id), recipient text NOT NULL,
 attempted_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz, received_at timestamptz,
 state text NOT NULL DEFAULT 'attempting', PRIMARY KEY(artifact_id, recipient)
);
CREATE OR REPLACE FUNCTION bi_pgi_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'PGI evidence and report artifacts are append only'; END $$;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='bi_pgi_protect_evidence') THEN
   CREATE TRIGGER bi_pgi_protect_evidence BEFORE UPDATE OR DELETE ON bi_pgi_evidence FOR EACH ROW EXECUTE FUNCTION bi_pgi_immutable();
 END IF;
 IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='bi_pgi_protect_artifact') THEN
   CREATE TRIGGER bi_pgi_protect_artifact BEFORE UPDATE OR DELETE ON bi_pgi_artifacts FOR EACH ROW EXECUTE FUNCTION bi_pgi_immutable();
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS bi_pgi_routes (
 contact_id uuid PRIMARY KEY REFERENCES bi_contacts(id) ON DELETE CASCADE,
 path text NOT NULL, reason text NOT NULL, evaluated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bi_pgi_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), dedupe text NOT NULL UNIQUE,
 company_id uuid, contact_id uuid NOT NULL, rep_id uuid, owner_id text, channel text NOT NULL,
 payload jsonb NOT NULL DEFAULT '{}', state text NOT NULL DEFAULT 'pending'
   CHECK(state IN ('pending','claimed','manual','done','cancelled','dead','uncertain')),
 attempts integer NOT NULL DEFAULT 0, due_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), error text
);
CREATE INDEX IF NOT EXISTS bi_pgi_outbox_due ON bi_pgi_outbox(due_at) WHERE state IN ('pending','claimed');
CREATE UNIQUE INDEX IF NOT EXISTS bi_pgi_outbox_firm ON bi_pgi_outbox(company_id)
 WHERE state IN ('pending','claimed','manual','uncertain') AND channel NOT IN ('human','review');
CREATE TABLE IF NOT EXISTS bi_pgi_tokens (
 digest text PRIMARY KEY, contact_id uuid NOT NULL, company_id uuid NOT NULL, campaign text NOT NULL,
 destination text NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE TABLE IF NOT EXISTS bi_pgi_enrichment (
 contact_id uuid NOT NULL, provider text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL, cost_cents integer NOT NULL CHECK(cost_cents>=0),
 result text NOT NULL DEFAULT 'reserved', email text, request_id uuid PRIMARY KEY
);
CREATE INDEX IF NOT EXISTS bi_pgi_enrichment_cache ON bi_pgi_enrichment(contact_id,expires_at);
CREATE INDEX IF NOT EXISTS bi_pgi_rep_contact ON bi_field_contacts(contact_id);
CREATE INDEX IF NOT EXISTS bi_pgi_flow_contact ON bi_flow_members(contact_id);
CREATE INDEX IF NOT EXISTS bi_pgi_li_contact ON bi_li_enrollments(contact_id);

-- A handoff affects campaign control only. Keep the introducing rep on the evidence.
CREATE OR REPLACE VIEW bi_pgi_owners AS
 SELECT DISTINCT ON (coalesce(c.company_id,f.company_id)) coalesce(c.company_id,f.company_id) company_id,
        f.rep_id,f.pgi_control,f.id field_id,f.contact_id,f.rep_stage
 FROM bi_field_contacts f LEFT JOIN bi_contacts c ON c.id=f.contact_id
 WHERE coalesce(c.company_id,f.company_id) IS NOT NULL
 ORDER BY coalesce(c.company_id,f.company_id), f.created_at,f.id;

CREATE OR REPLACE VIEW bi_pgi_active AS
 SELECT m.id,c.company_id,m.contact_id,'email' channel,m.created_at FROM bi_flow_members m
 JOIN bi_contacts c ON c.id=m.contact_id JOIN bi_flows f ON f.id=m.flow_id
 WHERE m.status IN ('queued','active') AND f.status IN ('active','paused')
 UNION ALL SELECT e.id,c.company_id,e.contact_id,'linkedin',e.created_at FROM bi_li_enrollments e
 JOIN bi_contacts c ON c.id=e.contact_id JOIN bi_li_sequences s ON s.id=e.sequence_id
 WHERE e.status='active' AND s.status<>'archived'
 UNION ALL SELECT e.id,c.company_id,e.contact_id,'sequence',e.created_at FROM bi_sequence_enrollments e
 JOIN bi_contacts c ON c.id=e.contact_id WHERE e.status='active';

-- Shared send-time guard for existing BRM sequences and the acquisition scheduler.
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
   OR EXISTS (SELECT FROM bi_pgi_evidence v WHERE v.verified AND v.kind IN ('opt_out','replied','booked','met','signed_up','intake_sent')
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
