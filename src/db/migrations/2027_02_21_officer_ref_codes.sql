-- BI_SERVER_OFFICER_REF_LINKS_v1 - each lender loan officer (bi_lender_login_contacts) gets a referral code for their
-- own link and QR code; applications that come in through it are tagged to that officer and lender.
ALTER TABLE bi_lender_login_contacts ADD COLUMN IF NOT EXISTS ref_code text;
CREATE UNIQUE INDEX IF NOT EXISTS bi_lender_login_contacts_ref_code_idx ON bi_lender_login_contacts (ref_code) WHERE ref_code IS NOT NULL;
