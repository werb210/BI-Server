-- BI_SERVER_PARTNER_STATEMENTS_v1 - one monthly activity statement per lender partner.
CREATE TABLE IF NOT EXISTS bi_partner_statements (
  month date NOT NULL,
  lender_id uuid NOT NULL,
  sent_to text,
  referrals integer NOT NULL DEFAULT 0,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (month, lender_id)
);
