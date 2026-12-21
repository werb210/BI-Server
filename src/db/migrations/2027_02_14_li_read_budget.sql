-- BI_SERVER_LI_READ_BUDGET_v1 - LinkedIn restricted an account (2026-12-21) for reading "an unusually high volume of
-- profile data". Every read of LinkedIn data now comes out of a daily allowance per account, smaller for two weeks
-- after an account is linked or comes back from a restriction. A Sales Navigator search continues day by day.
CREATE TABLE IF NOT EXISTS bi_li_read_budget (
  account_id text NOT NULL,
  day        date NOT NULL,
  kind       text NOT NULL,
  used       integer NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, day, kind)
);
ALTER TABLE bi_li_unipile_accounts ADD COLUMN IF NOT EXISTS warm_from timestamptz;
UPDATE bi_li_unipile_accounts SET warm_from = now() WHERE warm_from IS NULL;
ALTER TABLE bi_li_unipile_accounts ALTER COLUMN warm_from SET DEFAULT now();
ALTER TABLE bi_li_intakes ADD COLUMN IF NOT EXISTS next_offset integer NOT NULL DEFAULT 0;
ALTER TABLE bi_li_intakes ADD COLUMN IF NOT EXISTS max_people integer NOT NULL DEFAULT 2500;
ALTER TABLE bi_li_intakes ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT ARRAY['lender']::text[];
ALTER TABLE bi_li_intakes ADD COLUMN IF NOT EXISTS user_name text;
-- Searches started under the old all-at-once code are not restarted from the top.
UPDATE bi_li_intakes SET status = 'failed', error = coalesce(error, 'Stopped: searches now run within a daily LinkedIn allowance. Paste the link again.'), finished_at = coalesce(finished_at, now())
 WHERE status = 'running' AND next_offset = 0;
