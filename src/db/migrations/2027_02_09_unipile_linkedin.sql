-- BI_SERVER_UNIPILE_v1 (Todd 2026-12-20) - LinkedIn steps run through Unipile from Todd's and Andrew's own accounts.
-- Safe to re-run.

-- Which Unipile account (acc_...) sends for which staff member.
CREATE TABLE IF NOT EXISTS bi_li_unipile_accounts (
  user_id     text PRIMARY KEY,
  user_name   text,
  account_id  text NOT NULL,
  own_provider_id text,
  enabled     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The person's LinkedIn id (ACo...) so webhooks can be matched to the contact.
ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS linkedin_provider_id text;
CREATE INDEX IF NOT EXISTS bi_contacts_linkedin_provider_idx ON bi_contacts (linkedin_provider_id) WHERE linkedin_provider_id IS NOT NULL;

-- Every LinkedIn thing that happened, for the CRM timeline and the PGI register (invites and accepts are kept here too,
-- but the register leaves them out).
CREATE TABLE IF NOT EXISTS bi_li_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id  uuid,
  enrollment_id uuid,
  user_id     text,
  kind        text NOT NULL,           -- visit, invite, accepted, message, video, inmail, read, replied, failed
  at          timestamptz NOT NULL DEFAULT now(),
  external_id text,                    -- Unipile message / event id, for de-duplication
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS bi_li_events_contact_idx ON bi_li_events (contact_id, at);
CREATE UNIQUE INDEX IF NOT EXISTS bi_li_events_external_uq ON bi_li_events (kind, external_id) WHERE external_id IS NOT NULL;

-- Short videos for video-message steps.
CREATE TABLE IF NOT EXISTS bi_li_videos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     text,
  owner_name   text,
  name         text NOT NULL,
  content_type text NOT NULL,
  size_bytes   integer NOT NULL,
  content      bytea NOT NULL,
  is_default   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- The sequence that people move to when the email flow ends without engagement, and run-by-Unipile switch.
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS after_email boolean NOT NULL DEFAULT false;
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS autopilot boolean NOT NULL DEFAULT false;

-- Engagement on the LinkedIn side.
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS engaged_at timestamptz;
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS engaged_how text;

-- Sales Navigator intakes (what was pasted and what happened to each person).
CREATE TABLE IF NOT EXISTS bi_li_intakes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  url         text NOT NULL,
  sequence_id uuid,
  user_id     text,
  status      text NOT NULL DEFAULT 'running',
  found       integer NOT NULL DEFAULT 0,
  matched     integer NOT NULL DEFAULT 0,
  created     integer NOT NULL DEFAULT 0,
  to_email    integer NOT NULL DEFAULT 0,
  to_linkedin integer NOT NULL DEFAULT 0,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
