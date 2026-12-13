-- BI_SERVER_REP_STAGES_v1 fix (2026-12-13) - "other" (a law firm, an adviser) is a rep contact type; the check only
-- allowed lender and broker, so adding Fogel Law Group to Tony's list failed.
ALTER TABLE bi_field_contacts DROP CONSTRAINT IF EXISTS bi_field_contacts_audience_check;
ALTER TABLE bi_field_contacts ADD CONSTRAINT bi_field_contacts_audience_check CHECK (audience IS NULL OR audience IN ('lender', 'broker', 'other'));
