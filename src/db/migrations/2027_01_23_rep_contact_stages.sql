-- BI_SERVER_REP_STAGES_v1 (Todd 2026-12-13) - a rep (Tony) does his own outreach. He records where each contact is
-- (Contacted ... Partner signed up / Not interested); Boreal sends nothing unless he asks; the firm goes on the PGI
-- register as soon as he enters it, and the register shows his stage to PGI America.
ALTER TABLE bi_field_contacts ADD COLUMN IF NOT EXISTS rep_stage text;
ALTER TABLE bi_field_contacts ADD COLUMN IF NOT EXISTS rep_stage_at timestamptz;
CREATE TABLE IF NOT EXISTS bi_field_contact_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  field_contact_id uuid NOT NULL REFERENCES bi_field_contacts(id) ON DELETE CASCADE,
  stage text NOT NULL,
  note text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bi_field_contact_stages_contact_idx ON bi_field_contact_stages (field_contact_id, at DESC);
