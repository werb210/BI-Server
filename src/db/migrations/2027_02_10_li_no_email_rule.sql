-- BI_SERVER_LI_EMAIL_RULE_v1 (Todd 2026-12-20): people with an email were added to LinkedIn sequences alongside the email
-- flow. Take out the ones nothing has happened to yet (still on the first step, never engaged); they keep the email flow
-- and come back to LinkedIn through "after the email flow" when their emails finish. Re-running changes nothing.
UPDATE bi_li_enrollments e
   SET status = 'removed', updated_at = now()
  FROM bi_contacts c, bi_li_sequences s
 WHERE c.id = e.contact_id AND s.id = e.sequence_id
   AND e.status = 'active' AND e.step = 0 AND e.engaged_at IS NULL AND e.last_done_at IS NULL
   AND coalesce(e.source, '') NOT IN ('after_email', 'connections')
   AND coalesce(s.connected_only, false) = false
   AND coalesce(btrim(c.email), '') <> '';
