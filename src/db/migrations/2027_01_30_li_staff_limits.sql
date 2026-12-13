-- BI_SERVER_LI_MY_LIMITS_v1 (Todd 2026-12-13) - each person's own LinkedIn limits (Andrew's new account starts at 10
-- invitations a day) and the name used for {my_name} and the sequence's Team column.
CREATE TABLE IF NOT EXISTS bi_li_staff (
  user_id text PRIMARY KEY,
  name text,
  invites_per_day integer NOT NULL DEFAULT 20,
  actions_per_day integer NOT NULL DEFAULT 40,
  updated_at timestamptz NOT NULL DEFAULT now()
);
