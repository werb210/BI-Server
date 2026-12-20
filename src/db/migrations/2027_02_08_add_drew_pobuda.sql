-- BI_SERVER_AUTO_REPLY_RULES_v1 (Todd 2026-12-20, Sunday list item 9) - Drew Pobuda at Independent Bank, named in Cindy
-- Wichern's automatic reply, added by hand: same firm and tags as Cindy, no email or phone yet. Safe to re-run.
INSERT INTO bi_contacts (full_name, first_name, last_name, company_id, tags, country, notes, source_first, outreach_status, outreach_updated_at)
SELECT 'Drew Pobuda', 'Drew', 'Pobuda', c.company_id,
       (SELECT array_agg(DISTINCT t) FROM unnest(coalesce(c.tags, '{}') || ARRAY['referred by auto-reply']) t),
       c.country, 'Named in Cindy Wichern''s automatic reply (Independent Bank). No email or phone yet.', 'auto-reply referral', 'cold', now()
  FROM bi_contacts c
 WHERE c.full_name ILIKE 'Cindy Wichern%'
   AND NOT EXISTS (SELECT 1 FROM bi_contacts d WHERE d.full_name ILIKE 'Drew Pobuda%')
 ORDER BY c.created_at
 LIMIT 1;
