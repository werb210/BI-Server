-- BI_SERVER_REGISTER_WEEKLY_v1 (Todd 2026-12-15): every Friday, email PGI America Boreal's section 5.1 registrations.
CREATE TABLE IF NOT EXISTS bi_pgi_register_weekly (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  to_address text,
  cc_address text,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bi_pgi_register_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sent_at timestamptz NOT NULL DEFAULT now(),
  to_address text NOT NULL,
  cc_address text,
  firms integer NOT NULL,
  new_firms integer NOT NULL,
  is_test boolean NOT NULL DEFAULT false,
  week_key text
);
CREATE INDEX IF NOT EXISTS bi_pgi_register_sends_week_idx ON bi_pgi_register_sends (week_key) WHERE NOT is_test;
