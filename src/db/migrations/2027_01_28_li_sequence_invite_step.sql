-- BI_SERVER_LI_SEQUENCE_BUILDER_v1 (Todd 2026-12-13) - the drag-and-drop builder allows steps before the invitation
-- (view profile, follow); the sequence remembers which step is the invitation.
ALTER TABLE bi_li_sequences ADD COLUMN IF NOT EXISTS invite_step integer NOT NULL DEFAULT 0;
