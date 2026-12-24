-- BI_SERVER_PARTNER_TRACKER_v1 - where each signed lender partner is after sign-up: trained, first referral, active.
ALTER TABLE bi_lenders ADD COLUMN IF NOT EXISTS trained_at timestamptz;
ALTER TABLE bi_lenders ADD COLUMN IF NOT EXISTS trained_by text;
ALTER TABLE bi_lenders ADD COLUMN IF NOT EXISTS agreement_signed_at timestamptz;
