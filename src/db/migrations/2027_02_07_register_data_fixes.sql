-- BI_SERVER_REGISTER_CLEAN_v1 (Todd 2026-12-20) - bad firm data seen in the Dec 18 register email. Safe to re-run:
-- each fix only touches rows that still hold the wrong value.

-- Happen Bank is in Lehi, Utah, not California.
UPDATE bi_companies SET province = 'UT'
 WHERE (legal_name ILIKE 'Happen Bank%' OR operating_name ILIKE 'Happen Bank%')
   AND city ILIKE 'Lehi%' AND coalesce(province, '') IN ('CA', 'California');

-- U.S. Bank: headquarters is Minneapolis, MN (the location held a postal code and "(HQ").
UPDATE bi_companies SET city = 'Minneapolis', province = 'MN', country = 'US'
 WHERE (legal_name ILIKE 'U.S. Bank%' OR operating_name ILIKE 'U.S. Bank%' OR legal_name ILIKE 'US Bank%' OR operating_name ILIKE 'US Bank%')
   AND (coalesce(city, '') ~ '\d{5}|\(' OR coalesce(province, '') ~ '\d{5}|\(');

-- Job titles stored as a firm's city or state (Hancock Whitney, Alerus, Security National, SBA Lafayette, Bankwell, LMCU).
UPDATE bi_companies SET city = NULL
 WHERE city ~* '\m(officer|president|manager|director|vp|svp|evp|avp|chief|lender|lending|loan|banker|banking|senior|vice|underwriter|executive|specialist)\M';
UPDATE bi_companies SET province = NULL
 WHERE province ~* '\m(officer|president|manager|director|vp|svp|evp|avp|chief|lender|lending|loan|banker|banking|senior|vice|underwriter|executive|specialist)\M';
