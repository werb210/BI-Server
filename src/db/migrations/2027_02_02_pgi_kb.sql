-- BI_SERVER_PGI_KB_v1 (Todd 2026-12-17): the US PGI knowledge base on boreal.insure/questions.
-- Visitors ask questions; every 20 minutes new ones go to PGI America by email, copying staff. PGI America replies by
-- email; the answers wait in the portal until staff approve them, then they are published. Addresses are set in the
-- portal (Insurance > Marketing > Knowledge base), never here.
CREATE TABLE IF NOT EXISTS bi_kb_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question text NOT NULL,
  category text NOT NULL DEFAULT 'other',
  role text,                         -- lender | bank | broker | business_owner | other (who asked)
  asker_name text,
  asker_email text,
  asker_firm text,
  notify boolean NOT NULL DEFAULT false,
  contact_id uuid,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'sent', 'answered', 'approved', 'rejected')),
  batch_id uuid,
  batch_number integer,
  follow_up_note text,               -- what staff asked PGI America to add when they sent an answer back
  draft_answer text,                 -- the answer as received, waiting for review
  answer text,                       -- the approved, published answer
  answer_received_at timestamptz,
  approved_by text,
  approved_at timestamptz,
  published boolean NOT NULL DEFAULT false,
  notified_at timestamptz,
  source text NOT NULL DEFAULT 'website',
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bi_kb_questions_status_idx ON bi_kb_questions (status, created_at);
CREATE INDEX IF NOT EXISTS bi_kb_questions_batch_idx ON bi_kb_questions (batch_id);

CREATE TABLE IF NOT EXISTS bi_kb_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  sent_at timestamptz NOT NULL DEFAULT now(),
  to_address text NOT NULL,
  cc_address text,
  questions integer NOT NULL,
  raw_reply text,
  reply_at timestamptz
);

CREATE TABLE IF NOT EXISTS bi_kb_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  to_address text,
  cc_address text,
  reply_to text,
  answers_to text,                  -- who gets each newly approved answer (the field rep)
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- PGI America's answers of 2026-12-16 to the lender questions, approved for publishing.
INSERT INTO bi_kb_questions (id, question, category, role, status, answer, approved_by, approved_at, published, source, created_at) VALUES
('6b1a0c0d-0000-4000-8000-000000000001', 'Does the guarantor have to pay the lender''s demand before receiving the insurance proceeds?', 'claims', 'bank', 'approved',
 'No. The guarantor does not have to pay the bank first. The policy pays once the company has entered a formal insolvency procedure, that procedure has concluded, the assets have been sold and distributed, and the lender has made its final request for settlement under the guarantee. The insurer then pays the named insured, the guarantor, who pays the lender.',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z'),
('6b1a0c0d-0000-4000-8000-000000000002', 'Can insurance proceeds be paid directly to the lender, or jointly to the lender and the guarantor?', 'claims', 'bank', 'approved',
 'Proceeds are paid to the named insured. Whether a lender can also be named as an additional insured, open a claim or receive payment directly is governed by state insurance rules, and where they allow it, we will fully support it.',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z'),
('6b1a0c0d-0000-4000-8000-000000000003', 'Is there an SBA-specific legal opinion confirming the policy works with SBA 7(a) guaranty and liquidation requirements?', 'sba', 'bank', 'approved',
 'We have not obtained an SBA-specific legal opinion. The policy is a separate contract between the guarantor and the insurer. It does not change the loan documents, require lender approval, or change the SBA guaranty or the lender''s liquidation process. We would welcome your counsel''s review and comments.',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z'),
('6b1a0c0d-0000-4000-8000-000000000004', 'Are losses calculated before or after collateral liquidation and SBA guaranty payments?', 'claims', 'bank', 'approved',
 'Losses are calculated after collateral liquidation. The payment is based on the final amount demanded under the guarantee once the insolvency procedure has concluded and the assets have been distributed, up to the sum insured, less the guarantor''s retained share. The amount demanded excludes default fees and interest. Cover is up to 80% of the final amount demanded on secured loans, and up to 60% on unsecured loans.',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z'),
('6b1a0c0d-0000-4000-8000-000000000005', 'What does the insurance cost each year, and who pays for it?', 'cost', 'bank', 'approved',
 'The guarantor pays the premium. It is priced on the guarantee limit chosen, not the loan balance. Rates start as low as 1.8% of the Guarantee Limit of Insurance. It is a one-year, claims-made policy that can renew annually, with monthly payments available. US quotes open January 1, 2027, and policies can start from March 1, 2027.',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z'),
('6b1a0c0d-0000-4000-8000-000000000006', 'What happens if the guarantor cancels the policy before the loan matures?', 'cost', 'bank', 'approved',
 'The policy is claims-made, so claims can only be made and reported while it is active. Cover ends when the guarantor cancels, or when the insurer cancels after notice, for example for unpaid premium. If no claim or notification has been made, the guarantor receives a full refund within the 14-day cooling-off period, or a pro-rata refund after that.',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z'),
('6b1a0c0d-0000-4000-8000-000000000007', 'Are there exclusions for deteriorating business performance or financial distress?', 'underwriting', 'bank', 'approved',
 'The main exclusion is for circumstances the guarantor knew about or ought to have suspected before the policy started, such as an expected insolvency or demand. Underwriting reviews the loan agreement or SBA loan forms, 12 months of monthly profit and loss, the balance sheet, and AR and AP aging. Difficulties that arise after the policy starts are what the policy is for, provided they are reported to the Support Desk in writing as soon as possible.',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z'),
('6b1a0c0d-0000-4000-8000-000000000008', 'What obligations or potential liabilities does a lender take on under a referral arrangement?', 'lenders', 'bank', 'approved',
 'Lenders refer borrowers; they should not sell, advise on or handle the insurance unless they are licensed to do so. There is no revenue sharing with unlicensed referral partners. A referral partner typically earns a flat fee for each qualified referral, paid whether or not the borrower buys a policy and never per sale, and the borrower is told a fee may be paid. The lender has no underwriting or claims obligations and no liability for coverage decisions. The lender''s credit decision does not change, and the insurance should not be made a condition of the loan. The OCC addressed national banks and credit-related insurance in Interpretive Letter 1194 (September 2026), confirming a national bank may provide Personal Guarantee Insurance: https://www.occ.gov/topics/charters-and-licensing/interpretations-and-decisions/2026/int1194.pdf',
 'PGI America', '2026-12-16T21:53:00Z', true, 'seed', '2026-12-14T21:32:00Z')
ON CONFLICT (id) DO NOTHING;
