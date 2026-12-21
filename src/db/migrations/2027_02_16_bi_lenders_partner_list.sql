-- BI_SERVER_LENDER_PARTNER_LIST_v1 - Todd (2026-12-21): the Lenders list must show only lenders who actually signed up.
-- 69 rows were copied in on July 2, 2026 from Boreal Financial's own lender list by mistake, and three are our own test
-- rows. They come off the list (not deleted, logins untouched); the 69 stay in the CRM and marketing as lender companies.
ALTER TABLE bi_lenders ADD COLUMN IF NOT EXISTS on_partner_list boolean NOT NULL DEFAULT true;
ALTER TABLE bi_lenders ADD COLUMN IF NOT EXISTS partner_source text;
ALTER TABLE bi_lenders ADD COLUMN IF NOT EXISTS intake_id uuid;

UPDATE bi_lenders SET on_partner_list = false, partner_source = coalesce(partner_source, 'bf_lender_copy_2026_07_02')
 WHERE created_at >= '2026-07-01' AND created_at < '2026-07-04'
   AND coalesce(btrim(contact_full_name), '') = '' AND coalesce(btrim(contact_email), '') = '' AND user_id IS NULL;

UPDATE bi_lenders SET on_partner_list = false, partner_source = coalesce(partner_source, 'test_account')
 WHERE lower(btrim(company_name)) IN ('boreal demo lender', 'boreal financial', 'boreal risk management test lender');

-- Make sure each of the 69 is a lender company in the CRM, so flows and LinkedIn searches can reach its people.
UPDATE bi_companies co SET kind = 'lender',
       tags = (SELECT array_agg(DISTINCT t) FROM unnest(coalesce(co.tags, '{}') || ARRAY['lender']) t),
       website = coalesce(nullif(co.website, ''), l.website_url),
       country = coalesce(nullif(co.country, ''), 'Canada'), updated_at = now()
  FROM bi_lenders l
 WHERE l.partner_source = 'bf_lender_copy_2026_07_02'
   AND (lower(btrim(co.legal_name)) = lower(btrim(l.company_name)) OR lower(btrim(coalesce(co.operating_name, ''))) = lower(btrim(l.company_name)));

INSERT INTO bi_companies (legal_name, website, country, kind, tags)
SELECT btrim(l.company_name), l.website_url, 'Canada', 'lender', ARRAY['lender', 'from_bf_lender_list']
  FROM bi_lenders l
 WHERE l.partner_source = 'bf_lender_copy_2026_07_02' AND coalesce(btrim(l.company_name), '') <> ''
   AND NOT EXISTS (SELECT 1 FROM bi_companies co WHERE lower(btrim(co.legal_name)) = lower(btrim(l.company_name))
                      OR lower(btrim(coalesce(co.operating_name, ''))) = lower(btrim(l.company_name)))
ON CONFLICT DO NOTHING;
