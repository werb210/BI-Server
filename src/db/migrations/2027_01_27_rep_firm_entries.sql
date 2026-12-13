-- BI_SERVER_REP_FIRMS_v1 (Todd 2026-12-13) - a firm a rep logs without a person is kept as the firm (company_id on the
-- rep's row), not as a CRM "contact" named after the firm (those showed up in the LinkedIn invite list as people).
ALTER TABLE bi_field_contacts ADD COLUMN IF NOT EXISTS company_id uuid;
CREATE INDEX IF NOT EXISTS bi_field_contacts_company_idx ON bi_field_contacts (company_id) WHERE company_id IS NOT NULL;
-- Firm-only rows saved before this keep their firm.
UPDATE bi_field_contacts f SET company_id = c.company_id
  FROM bi_contacts c
 WHERE c.id = f.contact_id AND f.company_id IS NULL AND f.email IS NULL AND f.phone_e164 IS NULL AND c.company_id IS NOT NULL;
