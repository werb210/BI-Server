-- BI_SERVER_MARKETING_EVENTS_LINKEDIN_v1 (Todd 2026-12-08) - an event can be published on LinkedIn from the staff
-- portal; people who register on LinkedIn are added to the event. Idempotent.
ALTER TABLE bi_marketing_events ADD COLUMN IF NOT EXISTS linkedin_event_id text;
ALTER TABLE bi_marketing_events ADD COLUMN IF NOT EXISTS linkedin_event_url text;
CREATE UNIQUE INDEX IF NOT EXISTS bi_marketing_events_linkedin_event_uq ON bi_marketing_events (linkedin_event_id) WHERE linkedin_event_id IS NOT NULL;
