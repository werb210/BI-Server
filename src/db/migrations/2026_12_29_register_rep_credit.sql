-- BI_SERVER_REP_REGISTER_v1 (Todd 2026-11-30) - a bank or lender a field rep met goes on the PGI register, and the
-- register keeps which rep introduced it so the rep is credited (and paid under the rep agreement).
ALTER TABLE bi_pgi_register ADD COLUMN IF NOT EXISTS rep_id uuid;
CREATE INDEX IF NOT EXISTS bi_pgi_register_rep_idx ON bi_pgi_register (rep_id) WHERE rep_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bi_field_contacts_contact_idx ON bi_field_contacts (contact_id) WHERE contact_id IS NOT NULL;
