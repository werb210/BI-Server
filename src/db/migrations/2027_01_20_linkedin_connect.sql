-- BI_SERVER_LINKEDIN_CONNECT_v1 (Todd 2026-12-09) - invite PGI contacts to connect on LinkedIn by hand (LinkedIn has
-- no invite API): where each contact stands, and the connection note and first message wording. Idempotent.
ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS linkedin_status text;
ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS linkedin_status_at timestamptz;
ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS linkedin_status_by text;
CREATE INDEX IF NOT EXISTS bi_contacts_linkedin_todo_idx ON bi_contacts (created_at) WHERE linkedin_status IS NULL;
CREATE TABLE IF NOT EXISTS bi_linkedin_connect_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  note text,
  message text,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
