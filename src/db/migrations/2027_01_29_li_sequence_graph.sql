-- BI_SERVER_LI_IF_THEN_v1 (Todd 2026-12-13) - if/then LinkedIn sequences: the flow is a graph of steps (actions, waits,
-- if accepted / if replied / if has email with Yes and No paths). Each sequence belongs to a staff member (Todd and
-- Andrew each run their own, with their own daily limits), and keeps the Sales Navigator search it is fed from.
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS graph jsonb;
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS owner_user_id text;
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS owner_name text;
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS invite_daily_limit integer NOT NULL DEFAULT 20;
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS search_url text;
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS node_id text;
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS node_at timestamptz;
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE bi_li_actions ADD COLUMN IF NOT EXISTS node_id text;
ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS linkedin_sales_url text;
CREATE INDEX IF NOT EXISTS bi_li_actions_by_day_idx ON bi_li_actions (done_by, done_at);
-- Team: staff who work the sequence together. Each person in it is worked by one of them only (assigned_to), so the same
-- person never gets an invitation from both.
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS team jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS assigned_to text;
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS assigned_name text;
ALTER TABLE bi_li_enrollments ADD COLUMN IF NOT EXISTS replied_at timestamptz;
CREATE INDEX IF NOT EXISTS bi_li_enrollments_assigned_idx ON bi_li_enrollments (assigned_to) WHERE status = 'active';
