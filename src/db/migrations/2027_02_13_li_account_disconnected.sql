-- BI_SERVER_LI_ACCOUNT_DISCONNECTED_v1 - a LinkedIn account Unipile lost the session for: flagged, owner told once,
-- retried every 30 minutes instead of every few minutes, cleared on the first step that works again.
ALTER TABLE bi_li_unipile_accounts ADD COLUMN IF NOT EXISTS disconnected_at timestamptz;
ALTER TABLE bi_li_unipile_accounts ADD COLUMN IF NOT EXISTS disconnect_reason text;
ALTER TABLE bi_li_unipile_accounts ADD COLUMN IF NOT EXISTS disconnect_checked_at timestamptz;
