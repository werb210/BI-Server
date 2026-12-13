-- BI_SERVER_LI_CONNECTIONS_v1 (Todd 2026-12-13) - a sequence can be for people already connected (it starts with a
-- message, no invitation), and each sequence can have its own invitations a day (e.g. 10 from the search, 10 from the
-- CRM). People imported from a LinkedIn connections export go straight to the person who imported them.
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS connected_only boolean NOT NULL DEFAULT false;
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS invites_per_day integer;
CREATE TABLE IF NOT EXISTS bi_li_connections (
  user_id text NOT NULL,
  contact_id uuid NOT NULL,
  connected_on date,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, contact_id)
);
