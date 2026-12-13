-- BI_SERVER_LINKEDIN_SEQUENCES_v1 (Todd 2026-12-13) - LinkedFusion-style sequences run from the portal: an invitation
-- step then message steps, a daily limit (30-40), Monday to Friday 9 am to 4 pm, and statistics. Each step is done by a
-- person in a fast session screen (the portal never acts on LinkedIn by itself).
CREATE TABLE IF NOT EXISTS bi_li_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'paused',
  daily_limit integer NOT NULL DEFAULT 35,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bi_li_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL REFERENCES bi_li_sequences(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL,
  step integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  last_done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS bi_li_enrollments_uq ON bi_li_enrollments (sequence_id, contact_id);
CREATE INDEX IF NOT EXISTS bi_li_enrollments_active_idx ON bi_li_enrollments (status, sequence_id) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS bi_li_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id uuid NOT NULL REFERENCES bi_li_enrollments(id) ON DELETE CASCADE,
  sequence_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  step integer NOT NULL,
  kind text NOT NULL,
  outcome text NOT NULL,
  done_by text,
  done_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bi_li_actions_day_idx ON bi_li_actions (done_at);
CREATE INDEX IF NOT EXISTS bi_li_actions_seq_idx ON bi_li_actions (sequence_id, kind, outcome);
