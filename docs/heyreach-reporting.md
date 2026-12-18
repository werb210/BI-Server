# HeyReach reporting — BI only

This is a read-only integration with HeyReach's documented API, plus an explicit CRM intake and verified reply review.
It never starts campaigns, sends messages or invitations, exports LinkedIn sessions or credentials, or changes the existing email flows or Friday carrier report schedule.

## Azure configuration (BI-Server only)
- HEYREACH_REPORTING_ENABLED=true after authorized service access and data processing have been confirmed. Default disabled.
- HEYREACH_API_KEY: set in an Azure app setting or Key Vault reference, not source control or the browser.
- HEYREACH_LIST_IDS: comma-separated numeric IDs for the approved BRM lists.
- HEYREACH_CAMPAIGN_IDS: comma-separated numeric IDs for the approved BRM campaigns.
- BI_WORKERS_ENABLED=false on staging. Production can use the existing worker switch. The worker reads one page per configured scope every five minutes; it does not execute outreach. Large lists take multiple passes. The portal also offers explicit page sync.

## Usage
Open Insurance > Marketing > LinkedIn > HeyReach reporting as an administrator with BI access.
Select an approved list or campaign; Sync next page reads 100 records. Reported totals are observed snapshots, not guaranteed live membership (removed records can still appear as previously observed). The 30-day campaign totals are a separate provider analytics request.
An exact canonical personal profile link is the only automatic CRM match. Ambiguous or name-only matches require review.
Import creates an outreach-excluded CRM contact without company assignment, consent or a verified email. Existing contacts are not overwritten. Supplier email is a candidate only.
Current CRM routing and email opens/clicks/replies, attributed website activity, and existing PGI firm registration are displayed separately. Provider MessageReply is not a verified substantive reply. Review the actual reply and date before recording it; existing lending-firm and suppression rules determine PGI registration. Opens are not a verified read, and invites/acceptances/sent messages are not qualifying evidence.
The carrier's Friday report remains unchanged. No vendor data or credentials are sent to Craig from this integration directly.

## Pre-production checks
- Confirm both administrators' signed token includes BI and verify cross-silo denial.
- In staging configure a test-only vendor list/campaign; verify sync, duplicate imports, profile mismatch, vendor outage, exact identity, email candidate, and CRM timeline.
- Verify opt-outs and exclusions stay intact. Test a genuine qualifying reply with a designated test lender before enabling in production.
- Verify existing weekly carrier delivery separately; this change does not repair a pre-existing mail delivery failure.

API docs: https://docs.heyreach.io/hey-reach-api/lists/get-leads-from-list
https://docs.heyreach.io/hey-reach-api/campaigns/get-leads-from-campaign
https://docs.heyreach.io/hey-reach-api/analytics/get-overall-stats-by-campaign

Not included: automatic enrollment/send, vendor webhook delivery, external email enrichment calls, read receipts, and new identity tracking pixels. 
