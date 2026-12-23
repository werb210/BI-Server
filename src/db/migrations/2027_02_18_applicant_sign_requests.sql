-- BI_SERVER_APPLICANT_SIGN_REQUESTS_v1 (Todd 2026-12-23) - documents waiting for the applicant to sign in the Boreal
-- Risk Management app. Staff add the signing link (from the insurer or e-signature service); the app shows it under
-- "To sign" and opens it. Idempotent.
CREATE TABLE IF NOT EXISTS bi_applicant_sign_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES bi_applications(id) ON DELETE CASCADE,
  title text NOT NULL,
  url text NOT NULL,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'opened', 'signed', 'cancelled')),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  opened_at timestamptz,
  signed_at timestamptz
);
CREATE INDEX IF NOT EXISTS bi_applicant_sign_requests_app_idx ON bi_applicant_sign_requests (application_id, created_at DESC);
