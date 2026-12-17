-- BI_SERVER_PGI_KB_LENDER_CLAIM_v1 (Todd 2026-12-17) - lead with what the lender CAN do, in the words of PGicover's
-- approved deck (slide 8): the lender can be named as an additional insured and can start a claim with its demand
-- notice. Only changes the answer if staff have not edited it since the seed. Idempotent.
UPDATE bi_kb_questions
   SET question = 'Who is the policyholder, and can the lender be named on the policy and start a claim?',
       answer = 'Yes. The business owner is the named insured, and the lender can be named on the policy as an additional insured. The lender can start a claim by sending its demand notice under the guarantee. Both are subject to the policy terms and the insurance rules of the state.' || E'\n\n' ||
                'The insurer pays the named insured for an eligible claim. The policy is claims-made, so it must be active and claims reported on time. There is no subrogation against the insureds for covered amounts. Credit and collection remain the lender''s responsibility.',
       updated_at = now()
 WHERE id = '6b1a0c0d-0000-4000-8000-000000000105'
   AND answer LIKE 'The business owner is the named insured, and the insurer pays the named insured for an eligible claim.%';
