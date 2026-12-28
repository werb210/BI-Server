-- BI_SERVER_MAYA_BI_v1 (Todd 2026-12-27) - call checks for PGI applications (written by BF-Server after a Boreal Risk
-- Management call), and a researched opening line per contact for outreach emails. Safe to run again.
CREATE TABLE IF NOT EXISTS bi_conversation_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL,
  source text NOT NULL,
  source_id text NOT NULL,
  source_at timestamptz,
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS bi_conversation_checks_source_uq ON bi_conversation_checks (source, source_id);
CREATE INDEX IF NOT EXISTS bi_conversation_checks_app_idx ON bi_conversation_checks (application_id, created_at DESC);

ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS opening_line text;
ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS opening_line_at timestamptz;
