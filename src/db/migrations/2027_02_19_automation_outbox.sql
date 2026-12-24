-- BI_SERVER_AUTOMATION_EVENTS_v1 - PGI events for the BI silo's workflows (run by BF-Server's workflow engine).
-- Database triggers write each event here, whatever code path changed the row; workers/automationOutbox.ts sends them
-- to BF-Server (POST /api/service/automation-events) and marks them sent. Demo applications are left out.
CREATE TABLE IF NOT EXISTS bi_automation_outbox (
  id bigserial PRIMARY KEY,
  trigger text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('application', 'contact')),
  subject_id uuid NOT NULL,
  from_stage text,
  to_stage text,
  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);
CREATE INDEX IF NOT EXISTS bi_automation_outbox_unsent_idx ON bi_automation_outbox (id) WHERE sent_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bi_automation_outbox_dedupe_idx ON bi_automation_outbox (dedupe_key) WHERE dedupe_key IS NOT NULL;

-- The portal's 10 stages; older rows and the Kanban still write the legacy stage enum (same aliases as the portal's biStages.ts).
CREATE OR REPLACE FUNCTION bi_stage_norm(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_catalog AS
$FN$ SELECT CASE p WHEN 'new_application' THEN 'created' WHEN 'documents_pending' THEN 'document_review' WHEN 'docs_rejected' THEN 'document_review'
  WHEN 'sent_to_pgi' THEN 'submitted' WHEN 'quoted' THEN 'under_review' WHEN 'bound' THEN 'policy_issued' WHEN 'claim' THEN 'policy_issued' ELSE p END $FN$;

CREATE OR REPLACE FUNCTION bi_automation_app_events() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS
$FN$
DECLARE old_s text; new_s text;
BEGIN
  IF coalesce(NEW.is_demo, false) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, to_stage)
    VALUES ('bi.application.created', 'application', NEW.id, coalesce(NEW.status, bi_stage_norm(NEW.stage::text)));
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    old_s := coalesce(OLD.status, bi_stage_norm(OLD.stage::text)); new_s := NEW.status;
  ELSIF NEW.stage IS DISTINCT FROM OLD.stage THEN
    old_s := bi_stage_norm(OLD.stage::text); new_s := bi_stage_norm(NEW.stage::text);
  END IF;
  IF new_s IS NOT NULL AND new_s IS DISTINCT FROM old_s THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, from_stage, to_stage) VALUES ('bi.application.stage_changed', 'application', NEW.id, old_s, new_s);
  END IF;
  IF NEW.quote_id IS NOT NULL AND OLD.quote_id IS DISTINCT FROM NEW.quote_id THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, to_stage) VALUES ('bi.quote.ready', 'application', NEW.id, coalesce(NEW.status, bi_stage_norm(NEW.stage::text)));
  END IF;
  IF NEW.policy_bound_at IS NOT NULL AND OLD.policy_bound_at IS NULL THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, to_stage) VALUES ('bi.policy.bound', 'application', NEW.id, coalesce(NEW.status, bi_stage_norm(NEW.stage::text)));
  END IF;
  RETURN NEW;
END;
$FN$;
DROP TRIGGER IF EXISTS bi_automation_app_events_trg ON bi_applications;
CREATE TRIGGER bi_automation_app_events_trg AFTER INSERT OR UPDATE ON bi_applications
  FOR EACH ROW EXECUTE FUNCTION bi_automation_app_events();

CREATE OR REPLACE FUNCTION bi_automation_doc_events() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS
$FN$
BEGIN
  IF NEW.application_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, extra)
    VALUES ('bi.document.uploaded', 'application', NEW.application_id, jsonb_build_object('document_type', coalesce(NEW.document_type::text, NEW.doc_type::text)));
  ELSIF NEW.review_status = 'rejected' AND OLD.review_status IS DISTINCT FROM 'rejected' THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, extra)
    VALUES ('bi.document.rejected', 'application', NEW.application_id, jsonb_build_object('document_type', coalesce(NEW.document_type::text, NEW.doc_type::text), 'reason', NEW.rejection_reason));
  END IF;
  RETURN NEW;
END;
$FN$;
DROP TRIGGER IF EXISTS bi_automation_doc_events_trg ON bi_documents;
CREATE TRIGGER bi_automation_doc_events_trg AFTER INSERT OR UPDATE OF review_status ON bi_documents
  FOR EACH ROW EXECUTE FUNCTION bi_automation_doc_events();

CREATE OR REPLACE FUNCTION bi_automation_contact_events() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS
$FN$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, to_stage) VALUES ('bi.contact.created', 'contact', NEW.id, NEW.outreach_stage);
    RETURN NEW;
  END IF;
  IF NEW.outreach_stage IS DISTINCT FROM OLD.outreach_stage THEN
    INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, from_stage, to_stage) VALUES ('bi.contact.stage_changed', 'contact', NEW.id, OLD.outreach_stage, NEW.outreach_stage);
  END IF;
  RETURN NEW;
END;
$FN$;
DROP TRIGGER IF EXISTS bi_automation_contact_events_trg ON bi_contacts;
CREATE TRIGGER bi_automation_contact_events_trg AFTER INSERT OR UPDATE OF outreach_stage ON bi_contacts
  FOR EACH ROW EXECUTE FUNCTION bi_automation_contact_events();

-- A reply: an email reply (bi_engagement_events 'replied'), a LinkedIn reply (bi_li_actions 'reply') or an inbound text
-- (bi_contact_activity, direction inbound). At most one event per contact a day.
CREATE OR REPLACE FUNCTION bi_automation_reply_events() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS
$FN$
DECLARE channel text;
BEGIN
  IF TG_TABLE_NAME = 'bi_engagement_events' THEN
    IF NEW.kind <> 'replied' THEN RETURN NEW; END IF;
    channel := 'email';
  ELSIF TG_TABLE_NAME = 'bi_li_actions' THEN
    IF NEW.kind <> 'reply' THEN RETURN NEW; END IF;
    channel := 'linkedin';
  ELSE
    IF coalesce(NEW.meta ->> 'direction', '') <> 'inbound' THEN RETURN NEW; END IF;
    channel := coalesce(NEW.event_type, 'sms');
  END IF;
  IF NEW.contact_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO bi_automation_outbox (trigger, subject_type, subject_id, extra, dedupe_key)
  VALUES ('bi.contact.replied', 'contact', NEW.contact_id, jsonb_build_object('channel', channel),
          'reply:' || NEW.contact_id::text || ':' || to_char(now() AT TIME ZONE 'America/Regina', 'YYYY-MM-DD'))
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  RETURN NEW;
END;
$FN$;
DROP TRIGGER IF EXISTS bi_automation_reply_events_trg ON bi_contact_activity;
CREATE TRIGGER bi_automation_reply_events_trg AFTER INSERT ON bi_contact_activity
  FOR EACH ROW EXECUTE FUNCTION bi_automation_reply_events();
DROP TRIGGER IF EXISTS bi_automation_reply_events_trg ON bi_engagement_events;
CREATE TRIGGER bi_automation_reply_events_trg AFTER INSERT ON bi_engagement_events
  FOR EACH ROW EXECUTE FUNCTION bi_automation_reply_events();
DROP TRIGGER IF EXISTS bi_automation_reply_events_trg ON bi_li_actions;
CREATE TRIGGER bi_automation_reply_events_trg AFTER INSERT ON bi_li_actions
  FOR EACH ROW EXECUTE FUNCTION bi_automation_reply_events();
