-- BI_SERVER_LI_CRM_SYNC_v1 - keep each linked LinkedIn account's connections in the CRM (resumable daily read).
ALTER TABLE bi_li_unipile_accounts ADD COLUMN IF NOT EXISTS relations_cursor text;
ALTER TABLE bi_li_unipile_accounts ADD COLUMN IF NOT EXISTS relations_synced_at timestamptz;
ALTER TABLE bi_li_unipile_accounts ADD COLUMN IF NOT EXISTS relations_seen integer NOT NULL DEFAULT 0;
ALTER TABLE bi_contacts ADD COLUMN IF NOT EXISTS linkedin_lookup_at timestamptz;
