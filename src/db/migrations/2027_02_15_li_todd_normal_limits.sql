-- BI_SERVER_LI_READ_BUDGET_v1 - Todd (2026-12-21): his LinkedIn account was not restricted; give it the normal daily
-- allowance now. Andrew's account (restricted) keeps its two-week warm-up.
UPDATE bi_li_unipile_accounts SET warm_from = now() - interval '15 days'
 WHERE account_id = 'acc_01maa55w4yfzrtt456ah29gh2k' AND warm_from > now() - interval '14 days';
