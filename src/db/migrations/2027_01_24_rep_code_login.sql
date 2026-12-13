-- BI_SERVER_REP_CODE_LOGIN_v1 (Todd 2026-12-13) - reps sign in at www.boreal.insure/rep with their mobile number or email
-- and a 6-digit code sent to them (no PIN to remember).
ALTER TABLE bi_field_reps ADD COLUMN IF NOT EXISTS login_code_hash text;
ALTER TABLE bi_field_reps ADD COLUMN IF NOT EXISTS login_code_expires_at timestamptz;
ALTER TABLE bi_field_reps ADD COLUMN IF NOT EXISTS login_code_tries integer NOT NULL DEFAULT 0;
ALTER TABLE bi_field_reps ADD COLUMN IF NOT EXISTS login_code_sent_at timestamptz;
CREATE INDEX IF NOT EXISTS bi_field_reps_email_idx ON bi_field_reps (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS bi_field_reps_phone_idx ON bi_field_reps (phone_e164) WHERE phone_e164 IS NOT NULL;
