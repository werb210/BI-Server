-- BI_SERVER_PGI_PACK_v1 (Todd 2026-12-29) - our own tracked PGI pack (in place of LinkedIn Smart Links, whose views never
-- leave Sales Navigator). Each person gets a personal link; what they open and for how long is saved here, puts their firm
-- on the PGI register, and a view of a minute or more alerts their owner. Idempotent.
CREATE TABLE IF NOT EXISTS bi_pack_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('video', 'pdf')),
  content_type text NOT NULL,
  size_bytes   integer NOT NULL,
  content      bytea NOT NULL,
  sort         integer NOT NULL DEFAULT 0,
  active       boolean NOT NULL DEFAULT true,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bi_pack_views (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id  uuid NOT NULL,
  sender_id   text,
  channel     text,
  session_id  text NOT NULL,
  item_id     uuid,
  started_at  timestamptz NOT NULL DEFAULT now(),
  last_at     timestamptz NOT NULL DEFAULT now(),
  seconds     integer NOT NULL DEFAULT 0,
  ip          text,
  user_agent  text
);
CREATE UNIQUE INDEX IF NOT EXISTS bi_pack_views_session_item_uq ON bi_pack_views (session_id, coalesce(item_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS bi_pack_views_contact_idx ON bi_pack_views (contact_id, started_at);
CREATE TABLE IF NOT EXISTS bi_pack_alerts (
  contact_id  uuid PRIMARY KEY,
  alerted_at  timestamptz NOT NULL DEFAULT now(),
  assignee    text
);
