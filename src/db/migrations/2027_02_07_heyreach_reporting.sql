-- Additive, isolated HeyReach reporting data. No campaign sends or changes to the register.
CREATE TABLE IF NOT EXISTS bi_heyreach_observations (
 source_kind text NOT NULL CHECK (source_kind IN ('list','campaign')),
 source_id bigint NOT NULL,
 profile_url text NOT NULL,
 full_name text NOT NULL,
 company_name text,
 position text,
 email_candidate text,
 sender_id text,
 sender_name text,
 campaign_status text,
 connection_status text,
 message_status text,
 last_action_at timestamptz,
 contact_id uuid REFERENCES bi_contacts(id) ON DELETE SET NULL,
 match_state text NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(source_kind,source_id,profile_url)
);
CREATE INDEX IF NOT EXISTS bi_heyreach_contact_idx ON bi_heyreach_observations(contact_id);
CREATE TABLE IF NOT EXISTS bi_heyreach_sync (
 source_kind text NOT NULL,
 source_id bigint NOT NULL,
 next_offset integer NOT NULL DEFAULT 0,
 total_count integer NOT NULL DEFAULT 0,
 last_synced_at timestamptz,
 last_complete_at timestamptz,
 PRIMARY KEY(source_kind,source_id)
);
