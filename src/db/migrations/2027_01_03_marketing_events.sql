-- BI_SERVER_MARKETING_EVENTS_v1 (Todd 2026-12-07) - events Tony works (trade shows, conferences, lunches, webinars):
-- plan the event with a checklist, add the people met there, and follow each one up. A lender or bank person met at an
-- event puts the firm on the PGI register ("met at <event>"); brokers stay off. Idempotent.
CREATE TABLE IF NOT EXISTS bi_marketing_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'trade_show',
  status text NOT NULL DEFAULT 'planning',
  starts_on date,
  ends_on date,
  city text,
  region text,
  country text,
  venue text,
  website text,
  rep_id uuid,
  owner_name text,
  budget_cents bigint,
  spent_cents bigint,
  goal text,
  notes text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bi_marketing_events_starts_idx ON bi_marketing_events (starts_on DESC);

CREATE TABLE IF NOT EXISTS bi_marketing_event_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES bi_marketing_events(id) ON DELETE CASCADE,
  title text NOT NULL,
  due_on date,
  done_at timestamptz,
  done_by text,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bi_marketing_event_tasks_event_idx ON bi_marketing_event_tasks (event_id);

CREATE TABLE IF NOT EXISTS bi_marketing_event_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES bi_marketing_events(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL,
  audience text NOT NULL DEFAULT 'lender',
  met_at timestamptz NOT NULL DEFAULT now(),
  notes text,
  follow_up_on date,
  followed_up_at timestamptz,
  followed_up_by text,
  follow_up_note text,
  added_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS bi_marketing_event_contacts_uq ON bi_marketing_event_contacts (event_id, contact_id);
CREATE INDEX IF NOT EXISTS bi_marketing_event_contacts_contact_idx ON bi_marketing_event_contacts (contact_id);
