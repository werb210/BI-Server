-- BI_SERVER_FLOW_CATCH_UP_v1 (Todd 2026-12-10) - a one-time "catch-up" email per flow (emails.x1), sent once to people
-- who had the first email before it was set (e.g. before the PGicover PDFs were attached). Idempotent.
CREATE TABLE IF NOT EXISTS bi_flow_catch_up_sends (
  member_id uuid NOT NULL,
  flow_id uuid NOT NULL,
  sent_at timestamptz,
  result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id)
);
CREATE INDEX IF NOT EXISTS bi_flow_catch_up_sends_flow_idx ON bi_flow_catch_up_sends (flow_id);
