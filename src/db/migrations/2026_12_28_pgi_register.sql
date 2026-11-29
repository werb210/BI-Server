-- BI_SERVER_PGI_REGISTER_v1 (Todd 2026-11-29) - proof that a bank or lender came from Boreal Risk Management.
-- A lender or bank firm goes on the register the first time one of its people really engages with us (a real click,
-- a reply, a booked call, a meeting, a demo, or opening or sending the partner intake). The date is frozen when it
-- goes on. PGI America (Craig) sees the register on a read-only page opened with a private link. Idempotent.
CREATE TABLE IF NOT EXISTS bi_partner_intakes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid,
  company_id uuid,
  email text,
  opened_at timestamptz,
  submitted_at timestamptz,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  existing_agreement boolean,
  existing_agreement_with text,
  existing_agreement_since text,
  attested_at timestamptz,
  consent_at timestamptz,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS bi_partner_intakes_contact_uq ON bi_partner_intakes (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bi_partner_intakes_company_idx ON bi_partner_intakes (company_id);

CREATE TABLE IF NOT EXISTS bi_pgi_register (
  company_id uuid PRIMARY KEY,
  registered_at timestamptz NOT NULL,
  registered_reason text NOT NULL,
  listed_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bi_pgi_register_registered_idx ON bi_pgi_register (registered_at);

CREATE TABLE IF NOT EXISTS bi_pgi_report_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  label text NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  last_viewed_at timestamptz,
  views integer NOT NULL DEFAULT 0
);
