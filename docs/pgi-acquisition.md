# PGI acquisition and registration v1

BI-Server on Azure App Service owns the BI CRM, its PostgreSQL evidence, routing, manual work and registration. No shared CRM, cross-silo joins, agent repository changes or new hosting are required. The production and staging slots may share a database. Use an isolated synthetic test database and fake transports for rehearsal.

## Rollout and recovery

1. Use the ordinary Azure startup migrator with `2027_02_05_pgi_acquisition.sql` and `2027_02_06_pgi_bf_events.sql` after approval. It adds tables, indexes, views, guards and nullable or defaulted columns. It does not rewrite historical registrations or reports. Deploy the additive schema before binaries that reference it. Check migration smoke on a fresh test database and again on the same database.
2. Keep `BI_WORKERS_ENABLED=false` in shared staging. Keep the existing PGI marketing hold in place. The acquisition worker requires `PGI_ACQUISITION_ENABLED=true`, workers enabled and `PGI_MARKETING_HOLD=off`. It runs every minute. Only explicit `PGI_DRY_RUN=false` permits execution. `PGI_PAUSED=true` stops new claims and managed email delivery. Set Azure slot values separately. The independent Friday job retains its existing settings. External BI conversation routes stay disabled regardless of flags.
3. Run the admin preview, check consent, exclusions and ownership with synthetic contacts, inspect the reconciliation endpoint and confirm deterministic campaign approvals. The scheduler rotates through 100 contacts and drains up to 25 jobs per tick. Keep all integrations off until their respective owners verify the contracts below. Only enable writes after approval. No production backfill or testing against a live mailbox is part of CI.
4. For rollback pause acquisition, turn off event ingestion and stop workers. Keep managed flows paused through any binary rollback. An older binary lacks the acquisition checks and can also reintroduce call tasks, acceptance registration and chat. Prefer a forward fix. Retain evidence, tokens, outbox, artifacts and prior sends. Never truncate them as a rollback. Revoke links as needed. The startup migration is replay-safe.
5. After ten minutes stale claims return to the queue. Retryable failures use exponential delay up to four attempts. Inspect dead jobs and correct the policy or integration before controlled recovery. Graph transport uncertainty requires provider reconciliation. Do not resend or release an uncertain operation without confirming its outcome.

## Rules and agreement review

The canonical key is the existing BI company UUID. Unresolved firms need CRM review. The first verified qualifying occurrence wins, ordered by source, account and external ID for ties. Late evidence is retained without redating. The register excludes brokers. A lender or bank's genuine click, verified substantive reply, booking, meeting, demo, direct rep introduction, event meeting, matched PGI question or authorized partner intake can qualify. CRM-only activities include imports, connection state, invites, acceptances, email opens, generic page views and bare QR scans. A manual reply timestamp alone does not certify content. No newly proposed website activity qualifies. Review the section 5.1 agreement with Todd and the carrier before expanding eligibility, revisiting brokerage treatment, credit or effective dates, or issuing corrections. No new compensation rules apply.

A card or manual field entry continues to mean a direct introduction under the existing rep workflow. Do not use that form for imports. The original firm owner controls staff enrollment. Historical credit, agreement signatures and rep stage records stay in place. Staff must verify uncertain identities and reply in their own authorized mailbox. No AI drafts or autonomous replies. The BI chat and voice entry points deny direct calls. Internal read-only staff analysis and non-conversational extraction remain separate.

## BF-portal

Use existing staff bearer authentication and BI silo. Under `/api/v1/bi/pgi-acquisition/v1` the following operations are available.

| Operation | Contract |
| --- | --- |
| GET /routes?offset=0 | Up to 500 contact decisions and reasons |
| GET /queue | Staff work, review items, pending and failed jobs. Respect the assigned owner. LinkedIn items require manual action through the existing queue. |
| POST /queue/:id/claim | Claim a task before acting. Only proceed on 204. LinkedIn claims recheck consent, ownership and live switches. |
| POST /queue/:id/complete | Assigned manual work only. Closing a review cannot qualify evidence. |
| GET /contacts/:id/evidence | Staff provenance, verification, attribution and timestamps |
| POST /preview | Admin or owner, read-only sample of the next batch |
| POST /backfill | Admin or owner, reconcile up to 1,000 historical activities and sync eligible register entries. Repeat safely. |
| POST /links | Admin or owner. JSON fields `contactId`, `campaign` (UUIDs), `destination`. Returns `url` and `digest`. |
| POST /links/:digest/revoke | Admin or owner. Invalidates the token immediately. |

Use `POST /api/v1/bi/linkedin-connect/enrollments/:enrollmentId/replied` with `verified_pgi_reply: true` only after the assigned person verifies a substantive PGI response. Pass `opt_out` or `automated` when applicable. No LinkedIn credential collection, scraping, private APIs or browser automation. Personal LinkedIn invitation and messaging execution stays disabled pending LinkedIn authorization. Existing sequence editing, manual work and approved graph email nodes remain available. Notices provide no inbox access.

The signed rep session can POST `/api/v1/field/contacts/:id/outreach` with `mode` equal to `rep`, `enroll` (that contact only), or `handoff` (release firm outreach to staff). GET `/api/v1/field/replies` returns that rep's own human follow-ups. Existing booking links, stage controls, requested callbacks and manually scheduled meetings remain available.

GET `/api/v1/bi/pgi-register/reconciliation` returns frozen acceptance registrations, earliest verified alternative, potential historical send dates and confirmed new send dates. A prior send after listing alone cannot establish inclusion. The second list identifies legacy click activities. BF-Server owns task completion and BI did not store a reliable BF task ID. Compare the flow, owner, person, exact system title, creation time and open state in BF before any change. Record task ID, reviewer, original text, timestamp and replacement there. Never cancel an unrelated, already completed, scheduled or requested callback. BI performs no destructive task edits.

GET `/api/v1/bi/pgi-register/weekly` includes delivery state and SHA-256. Each Friday from 09:00 America/Edmonton, the first claimant saves a frozen workbook, company membership and message envelope. Historical send rows still prevent duplicate sends. The private carrier page and workbook show firm, location, website, registration date and reason, approved business contact details and stage. Never expose internal evidence, rep identity, agreements or inbox contents. Provider acceptance is distinct from receipt. Compare recipients in the envelope against delivery rows after a failure. Reconcile missing or uncertain deliveries manually without replaying the entire week.

## Approval and routing

Use Azure configuration and Key Vault references. No provider secret belongs in the portal or source. Automatic routing requires a canonical lender or bank, an allowed country code in comma-separated `PGI_JURISDICTIONS`, recorded express consent with timestamp and no expiry breach, and the specific boolean under `bi_contacts.custom_fields.pgi_consent` for `email`, `linkedin`, `enrich` or `ads`. Unverified contacts require manual review until a contracted provider exists. Keep consent documentation in CRM. A suppression or stop takes priority. The scheduler uses existing active lender flows, with verified business addresses only. Enable only after confirming current templates and all country-specific requirements.

Allowlist comma-separated `UUID@SHA256` pairs in `PGI_APPROVED_FLOWS` and `PGI_APPROVED_GRAPHS`. Compute lowercase hex SHA-256 from UTF-8 JSON.stringify on the PostgreSQL driver result. Flow input is the array of emails, from_name, reply_to, link_url and booking_url in that order. Graph input is the stored graph object. Reapprove edits. Existing authorized staff campaigns retain their controls. An approved graph email node goes through the worker's SendGrid transport during business hours. Other LinkedIn actions remain human-owned. Only enable graph automation for teams with reviewed, assigned accounts.

## BI-Website and BF-Server

Enable internal ingress separately with `PGI_EVENTS_ENABLED=true`. Use HTTPS service-to-service calls only, with `X-Silo: BI` and HS256 bearer JWTs carrying `kind=service`, matching `iss` and `source`, `aud=bi-server`, `silo=BI`, the exact scope, issued time and expiration within five minutes. Use separate Azure secrets `PGI_WEBSITE_SECRET` and `BI_SERVICE_JWT_SECRET`. No browser service credentials. POST strict JSON to `/api/v1/bi/internal/pgi/v1`. Both operations require a stable `externalId` and ISO `occurredAt` with offset. Never send inbox bodies.

* **/visit** uses identity `bi-website` and scope `bi:pgi:visit`. Read the random `pgi` parameter, remove it from the visible URL and referrers, and send `token`, canonical `page`, booleans `consent`, `bot`, `prefetch`, `forwarded`, `identityVerified`. Possession alone is insufficient. Without independent identity confirmation and consent leave the visitor anonymous. Never instrument private registers, intakes or applications. Only allowlisted public HTTPS pages qualify for activity tracking. Only the token digest persists, with 30-day expiry. Returns 204 without identifying anyone.
* **/notification** is a separate legacy BI contract. BF #3653 does not call it. It uses identity `bf-server` and scope `bi:pgi:notify`. Provide `channel` (email or linkedin), `account`, `contactId`, `companyId`, `enrollmentId`, `messageId`, `kind`, `confidence` from zero to one, and booleans `mailboxAuthorized`, `sourceVerified`, `identityVerified`, `substantive`, `automated`, `bot`, `forwarded`. Require both mailbox and source attestations. Match LinkedIn assigned account and sent action ID, or email reply mailbox, flow member and sent key. Supported kinds are accepted, replied, opt_out, bounce, opened and clicked as applicable. Only attest a click after scanner and unsubscribe checks. Confidence below 0.98 or uncertain identity requires review. A mismatch returns 422. Return values include recorded, duplicate and review. Resolve an ambiguous notification with independently verified evidence and a distinct event ID.


## BF-Server pull contract

Verified against [BF #3653 at f90a1add](https://github.com/werb210/BF-Server/blob/f90a1adddb60e20f73e0fa9ce75c2bc31fef282b/docs/pgi-shared-services.md). Deploy neither component from this runbook without approval.

- Use the BF HTTPS origin in `BF_SERVER_URL` and a dedicated random Key Vault secret of at least 32 characters in `PGI_EVENTS_JWT_SECRET` on both workloads. Never share this key with general services, website, staff or agent credentials. BI issues 60-second HS256 service tokens with issuer bi-server, audience bf-server, silo BI and scope pgi:events. Requests carry X-Silo BI. No redirects.
- Publication requires BF's `PGI_EVENTS_ENABLED=true`. On BI the independent inbound worker requires `PGI_BF_CONSUMER_ENABLED=true`, enabled workers and no PGI pause. Default off. It writes CRM state even when outbound acquisition is dry or held. BI's website ingress switch is independent. Before enabling, mirror approved organizer email in `PGI_BOOKINGS_ORGANIZER`, numeric sponsored account in `PGI_AD_ACCOUNT_ID`, comma-separated form IDs in `PGI_FORM_IDS` and comma-separated approved person URNs in BI's `PGI_MAIL_ACCOUNTS_BI`. Keep BF's full mailbox mapping on BF only.
- Every 30 seconds BI POSTs without a body to `/api/pgi/v1/events/claim` for up to 25 events. BI commits a unique receipt, restricted evidence and either CRM effects or a review hold in one transaction. It then POSTs JSON `{"lease": UUID}` to `/api/pgi/v1/events/:id/ack`. Only 204 succeeds. Lost ACKs, expired leases, malformed input, conflicts and processing failures defer to BF's 2/4/8/16/32/64 minute leases and dead-event review. An unchanged replay is acknowledged without repeating effects. No lease tokens or bodies are logged.
- Match one CRM email including secondary addresses and a canonical firm. Unmatched prospects require verified CRM intake before retry. A submitted rep or company cannot transfer credit. Existing ownership controls routing. Suppression, conflicting identities, unapproved accounts and uncertain booking chains go to BI review. Staff must validate identity in BF before resolving a name-only notice. A notice never proves a reply. Message notices and forms route to people without granting consent. Invitation acceptance never qualifies.
- Only confirmed creation for an eligible lender or bank can qualify from this feed. Page replacements reference the previous UUID. Microsoft updates keep the same organizer and iCalUId. Explicit cancellation removes the active meeting from the BF projection, preserving any independent BI appointments, outreach stops, evidence, frozen registration and credit. Deleted appointments require human reconciliation. Never translate a phone booking into an outbound prospecting task.
- Roll back by disabling the BI consumer first, then BF publication. Retain inbox, pending leases, reviews, register and migrations. Reconcile pending BF publications before reactivating the legacy lead path.

### BI-Website

Continue authenticated visit ingestion as above. For booking availability call BF `GET /api/booking/slots?team=pgi&kind=teams`. Submit to BF `POST /api/booking` with team pgi, kind teams or phone, name, email, startsAt, optional company, campaign and rep. Phone requires an explicitly requested callback number. Use the existing opaque manage token for changes. Never put contact information in URLs. When BF publishes events, do not also submit a CRM lead or a synthetic reply. Keep external AI chat, voice and generated drafts disabled.

### BF-portal

Use BI staff auth with the BI silo and the acquisition base path above. Conflicting silos and service identities are denied. Do not cache evidence.

| Method | Result |
| --- | --- |
| GET /capabilities | Personal LinkedIn execution, enrichment and per-contact ads are false. Advertising is BF staff only. |
| GET /contacts/:id/bookings | Up to 100 current booking revisions including explicit cancellations, times and meeting type. |
| GET /bf/review | BI admin or owner only. Oldest 100 unresolved receipts with identifiers, reason, evidence and resolution. |
| POST /bf/review/:id | BI admin or owner only. JSON action retry after CRM correction or dismiss after investigation. Returns state applied, review or dismissed. Closed items return 409. No identity override. |

BF staff use BF's separate `GET /api/pgi/v1/review` and `POST /api/pgi/v1/review/:id` for producer identity review and dead deliveries. BI holds are acknowledged at BF and must be handled in BI.

### Capability inventory

BF #3653 has no BI service endpoint for contracted contact enrichment or per-contact advertising. Neither `/api/service/bi/pgi/v1/enrich` nor `/api/service/bi/pgi/v1/ads` is called. API availability alone does not establish a live grant. Use the existing BF staff session, BI silo, account-specific OAuth permissions and BF suppression checks for these confirmed routes.

| BF method and path | Purpose |
| --- | --- |
| GET /api/linkedin-ads/status | Connection and grant status |
| GET or POST /api/linkedin-ads/audiences/companies | Inspect or push the BI company audience |
| POST /api/linkedin-ads/audiences/push | Approved seed or exclusion lists |
| POST /api/linkedin-ads/pgi/target/:id | Configure a paused campaign only |
| GET /api/linkedin-ads/pgi/conversions | Aggregate 30-day reporting |

For reproducible verification, set DATABASE_URL to a disposable synthetic PostgreSQL test database and BF_CONTRACT_REPO to a local BF clone containing commit f90a1adddb60e20f73e0fa9ce75c2bc31fef282b. Run `npx vitest run bfPgiEvents.test pgiAcquisition.test`. The opt-in test reads those exact Git objects, mounts the real BF event router with a separate PostgreSQL schema and disables unrelated staff middleware. Ordinary BI CI runs the consumer fixtures without needing access to the private BF repository.
