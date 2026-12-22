-- BI_SERVER_LI_HIGHER_LIMITS_v1 (Todd 2026-12-22) - each person's own weekly invitation limit (default 100), and Todd's
-- mature account at 50 invitations and 100 actions a day, 250 invitations a week. Andrew and Tony keep their numbers.
ALTER TABLE bi_li_staff ADD COLUMN IF NOT EXISTS weekly_invites integer NOT NULL DEFAULT 100;
INSERT INTO bi_li_staff (user_id, name, invites_per_day, actions_per_day, weekly_invites)
SELECT a.user_id, a.user_name, 50, 100, 250 FROM bi_li_unipile_accounts a WHERE a.account_id = 'acc_01maa55w4yfzrtt456ah29gh2k'
ON CONFLICT (user_id) DO UPDATE SET invites_per_day = 50, actions_per_day = 100, weekly_invites = 250, updated_at = now();
