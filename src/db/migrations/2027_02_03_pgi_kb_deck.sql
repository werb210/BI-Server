-- BI_SERVER_PGI_KB_DECK_v1 (Todd 2026-12-17) - answers from PGicover's approved US lender deck (Craig approved the
-- collateral) and the Lender Questions emails. Kept high level: coverage levels and deductibles point to pgicover.com
-- (Craig, 2026-12-17). Idempotent.
INSERT INTO bi_kb_questions (id, question, category, role, status, answer, approved_by, approved_at, published, source, created_at) VALUES
('6b1a0c0d-0000-4000-8000-000000000101', 'What types of loans can Personal Guarantee Insurance be used with?', 'sba', 'bank', 'approved',
 'Seven lending categories, for SBA and conventional commercial loans that carry a personal guarantee:

SBA loans: SBA 7(a) and SBA 504.
Conventional commercial loans: term loans, lines of credit, equipment loans, acquisition loans and commercial real estate loans.

Each policy is subject to PGicover underwriting. SBA rules generally require owners of at least 20% to guarantee the loan (13 CFR 120.160). The SBA guaranty to the lender is separate from the insurance held by the owner.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000102', 'What is Personal Guarantee Insurance?', 'other', 'bank', 'approved',
 'A separate claims-made insurance policy held by the business owner who signs the personal guarantee. It helps limit the owner''s eligible personal loss if a business loan defaults and the guarantee is called.

It is not loan repayment insurance, a default-prevention product or an SBA-endorsed product.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000103', 'Does the insurance change the guarantee, the loan terms or the lender''s credit decision?', 'lenders', 'bank', 'approved',
 'No. The owner still signs the personal guarantee, and the loan terms, the lender''s rights and the credit approval process stay the same. The lender makes the credit decision; PGicover makes the insurance decision.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000104', 'How does the process work between the lender, the owner and PGicover?', 'lenders', 'bank', 'approved',
 '1. The lender approves the loan under its normal credit policy.
2. The owner receives information and decides whether to contact PGicover.
3. PGicover quotes, underwrites and arranges the policy directly with the owner.
4. The lender and owner complete the loan documents and the original guarantee.

The lender does not quote, advise on or sell the insurance.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000105', 'Who is the policyholder, and what is the lender''s role in a claim?', 'claims', 'bank', 'approved',
 'The business owner is the named insured, and the insurer pays the named insured for an eligible claim. Where the policy terms and state rules allow, the lender may be named as an additional insured and may open a claim through a demand notice.

The policy is claims-made, so it must be active and claims reported on time. There is no subrogation against the insureds for covered amounts. The policy does not guarantee repayment to the lender; credit and collection remain the lender''s responsibility.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000106', 'Can a national bank offer Personal Guarantee Insurance? What did the OCC say?', 'lenders', 'bank', 'approved',
 'In Interpretive Letter 1194 (September 3, 2026) the OCC recognized Personal Guarantee Insurance as credit-related insurance and found a proposed commercial-loan PGI product permissible for a national bank under 12 USC 24(Seventh) and GLBA section 302.

The ruling concerned a specific proposal with a captive reinsurance structure. It is not blanket approval of PGicover or of every lender model, and each institution must confirm its own charter, licensing, referral, compensation and compliance obligations. Read the letter: https://www.occ.gov/topics/charters-and-licensing/interpretations-and-decisions/2026/int1194.pdf',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000107', 'Does a lender need to form a captive or take on insurance risk?', 'lenders', 'bank', 'approved',
 'No. A referral partnership does not require the lender to take on insurance underwriting risk or form a captive. The lender keeps its normal compliance and operational responsibilities.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000108', 'When will Personal Guarantee Insurance be available in the United States?', 'cost', 'bank', 'approved',
 'US quotes are planned from January 1, 2027, and US policies may start from March 1, 2027, with availability planned in all 50 states. The program is already live in Canada. Availability is subject to policy wording, underwriting and launch readiness.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000109', 'How much of the guarantee does the policy cover?', 'cost', 'bank', 'approved',
 'The policy pays a share of the final amount demanded under the guarantee, after the guarantor''s retained share, up to the sum insured. Coverage levels and deductibles can change, so please see pgicover.com for the current details. The actual covered share is set out in each policy schedule.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000110', 'How can a lender or broker work with PGicover?', 'lenders', 'bank', 'approved',
 'PGicover appoints lenders and brokers directly, and terms are agreed individually. Options include a simple referral partnership, a referral pathway built into the lender''s origination workflow, or a lender program designed around eligible products, staff training and reporting.

Boreal Risk Management introduces partners and supports onboarding; PGicover handles applications, underwriting and policies.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z'),
('6b1a0c0d-0000-4000-8000-000000000111', 'Can a lender test this before rolling it out?', 'lenders', 'bank', 'approved',
 'Yes. A suggested 90-day pilot after launch, subject to lender and PGicover approval: prepare (choose loan products and teams, approve scripts, consent, legal review and the referral process), activate (train loan officers and introduce the option at agreed points), and measure (referrals, quotes, take-up, funded conversion, recovered loans and time to close). The success measure is more funded volume with unchanged credit standards.',
 'PGI America', '2026-12-17T18:00:00Z', true, 'seed', '2026-12-17T18:00:00Z')
ON CONFLICT (id) DO NOTHING;
