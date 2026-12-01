-- BI_SERVER_ACTIVITY_PREVIEWS_v1 - one-line timeline previews for bi_contact_activity rows, remade when the text changes.
CREATE TABLE IF NOT EXISTS bi_activity_previews (
  activity_id uuid PRIMARY KEY,
  summary text NOT NULL,
  source_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
