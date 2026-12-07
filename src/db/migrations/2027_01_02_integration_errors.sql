-- BI_SERVER_INTEGRATION_ERRORS_v1 - failures from SendGrid (and later Twilio, Microsoft, SignNow) in one place.
CREATE TABLE IF NOT EXISTS bi_integration_errors (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service      text NOT NULL,
  kind         text NOT NULL,
  message      text NOT NULL,
  target       text,
  context      jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz
);
CREATE INDEX IF NOT EXISTS bi_integration_errors_open_idx ON bi_integration_errors (service, occurred_at DESC) WHERE resolved_at IS NULL;
