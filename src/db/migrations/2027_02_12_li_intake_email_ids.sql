-- BI_SERVER_INTAKE_EMAIL_STATUS_v1 - remember who in a Sales Navigator search already had an email, so the portal can
-- say whether each was emailed before, emailed since, waiting, or not in any email flow.
ALTER TABLE bi_li_intakes ADD COLUMN IF NOT EXISTS email_contact_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[];
