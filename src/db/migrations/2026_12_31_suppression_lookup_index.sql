-- BI_SERVER_CRM_LIST_SPEED_v1 (2026-12-01) - the contact list's "why not a marketing contact" column looks suppressions
-- up by lower(coalesce(email, identifier, '')); without an index that scans the whole table once per contact.
CREATE INDEX IF NOT EXISTS idx_bi_suppressions_email_ident_lower
  ON bi_suppressions (lower(coalesce(email, identifier, '')));
