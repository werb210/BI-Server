import "express-async-errors";
import biCustomFieldsRoutes from "./routes/biCustomFieldsRoutes"; // BI_SERVER_CUSTOM_FIELDS_v1
import biLeadScoresRoutes from "./routes/biLeadScoresRoutes"; // BI_SERVER_LEAD_SCORES_v1
import { startCompanyFromEmailJob } from "./services/crmUnify/companyFromEmail"; // BI_SERVER_COMPANY_FROM_EMAIL_v1
import compression from "compression";
import cors from "cors";
import rateLimit from "express-rate-limit";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import swaggerUi from "swagger-ui-express";

import { openApiSpec } from "./docs/openapi";
import { pool, runMigrations } from "./db";
import { runSchemaRescue } from "./db/boot/schemaRescue";
import { startPremiumAccrualJob } from "./jobs/premiumAccrualJob";
import { startPurgeJob } from "./jobs/purgeJob";
import { startDocsReminderCronJob } from "./jobs/docsReminderCronJob";
import { biRateLimiter } from "./middleware/biRateLimit";
import { rateLimitKeyFromRequest } from "./middleware/rateLimitKey";
import { enforceBIPrefix } from "./middleware/biIsolation";
import biApplicationRoutes from "./routes/biApplicationRoutes";
import biPublicApplicationRoutes from "./routes/biPublicApplicationRoutes"; // BI_AUDIT_FIX_v58
// BI_SERVER_BLOCK_v248_APPLICATIONS_FROM_BF_v1
import biApplicationsFromBfRoutes from "./routes/biApplicationsFromBfRoutes";
// BI_SERVER_BLOCK_v249_DOCS_FROM_BF_v1
import biDocumentsFromBfRoutes from "./routes/biDocumentsFromBfRoutes";
// BI_SERVER_BLOCK_v250_MAYA_STAFF_PIPELINE_QUERY_v1
import biMayaStaffRoutes from "./routes/biMayaStaffRoutes";
// BI_SERVER_BLOCK_v251_OUTREACH_CRM_v1
import biOutreachCrmRoutes from "./routes/biOutreachCrmRoutes";
import biListImportRoutes from "./routes/biListImportRoutes"; // BI_SERVER_LIST_IMPORT_v1
import biFlowRoutes from "./routes/biFlowRoutes"; // BI_SERVER_EMAIL_FLOWS_v1
import biEngagementRoutes from "./routes/biEngagementRoutes"; // BI_SERVER_ENGAGEMENT_v1
import { pgiRegisterPublicRouter, pgiRegisterStaffRouter, startRegisterWeeklyJob } from "./routes/biPgiRegisterRoutes"; // BI_SERVER_PGI_REGISTER_v1
import { pgiPackPublicRouter, pgiPackStaffRouter } from "./routes/biPgiPackRoutes"; // BI_SERVER_PGI_PACK_v1
import { kbPublicRouter, kbStaffRouter, startKbBatchJob } from "./routes/biKbRoutes"; // BI_SERVER_PGI_KB_v1
import { marketingEventsRouter } from "./routes/biMarketingEventRoutes"; // BI_SERVER_MARKETING_EVENTS_v1
import biLinkedInEventRegistrations from "./routes/biLinkedInEventRegistrations"; // BI_SERVER_MARKETING_EVENTS_LINKEDIN_v1
import { biLinkedInConnectRouter, biLinkedInServiceRouter } from "./routes/biLinkedInConnectRoutes"; // BI_SERVER_LINKEDIN_CONNECT_v1
import { biUnipileRouter, biUnipileWebhookRouter } from "./routes/biUnipileRoutes"; // BI_SERVER_UNIPILE_v1
import { biWidgetRouter } from "./routes/biWidgetRoutes"; // BI_SERVER_MARKETING_WIDGET_v1
import biAuthRoutes, { biAppApplicantRoutes } from "./routes/biAuthRoutes";
import biCommissionRoutes from "./routes/biCommissionRoutes";
import biCrmRoutes from "./routes/biCrmRoutes";
import biCrmHistoryRoutes from "./routes/biCrmHistoryRoutes"; // BI_SERVER_CRM_HISTORY_RECYCLE_v1
import biActivityPreviewRoutes from "./routes/biActivityPreviewRoutes"; // BI_SERVER_ACTIVITY_PREVIEWS_v1
import biIntegrationErrorRoutes from "./routes/biIntegrationErrorRoutes"; // BI_SERVER_INTEGRATION_ERRORS_v1
import biContactAnalyticsRoutes from "./routes/biContactAnalyticsRoutes"; // BI_SERVER_CONTACT_ANALYTICS_v271
import biCompaniesFromBfRoutes from "./routes/biCompaniesFromBfRoutes"; // BI_SERVER_BLOCK_v418_COMPANIES_BY_IDS_FROM_BF
import biMarketingRoutes from "./routes/biMarketingRoutes";
import biMarketingEmailRoutes from "./routes/biMarketingEmailRoutes";
import { biMarketingEmailAssetPublicRouter, biMarketingEmailAssetUploadRouter } from "./routes/biMarketingEmailAssetRoutes";
import biPublicBrandRoutes from "./routes/biPublicBrandRoutes"; // BI_SERVER_EMAIL_LOGO_v24
import biVisitorTrackRoutes from "./routes/biVisitorTrackRoutes"; // BI_SERVER_BLOCK_v568_BI_VISITOR_JOURNEY
import biMarketingEmailCompatRoutes from "./routes/biMarketingEmailCompatRoutes"; // BI_EMAIL_COMPOSER_COMPAT_v1
import biInternalBuildRoutes from "./routes/biInternalBuildRoutes"; // BI_SERVER_BUILD_TRUTH_v18
import biSequencesRoutes from "./routes/biSequencesRoutes";
// BI_SERVER_BLOCK_v257_STAFF_DIRECTORY_v1
import biStaffRoutes from "./routes/biStaffRoutes";
import biDocumentRoutes from "./routes/biDocumentRoutes";
// BI_SERVER_BLOCK_BI_ROUND8_DETAIL_ENDPOINTS_v1
import biApplicationDetailRoutes from "./routes/biApplicationDetailRoutes";
import biEventsRoutes from "./routes/biEvents";
import biLenderRoutes from "./routes/biLenderRoutes";
import biPayoutRoutes from "./routes/biPayoutRoutes";
import biPolicyRoutes from "./routes/biPolicyRoutes";
import biQuoteRoutes from "./routes/biQuoteRoutes";
// BI_SERVER_REFERRAL_FROM_BF_v1 - referral system unified in BF; BI referrer self-service API removed.
// BI_SERVER_BLOCK_v242_PIPELINE_AND_REMINDERS_v1
import biJobs from "./routes/biJobs";
import biReportRoutes from "./routes/biReportRoutes";
import biRoutes from "./routes/biRoutes";
import biUnderwritingRoutes from "./routes/biUnderwritingRoutes";
import chatRoutes from "./routes/chat";
import intakeRoutes from "./routes/intake";
import mayaAnalyticsRoutes from "./routes/mayaAnalytics";
import pgiWebhookRoutes from "./routes/pgiWebhookRoutes";
import biSendgridWebhookRoutes from "./routes/biSendgridWebhookRoutes"; // BI_SENDGRID_EVENT_WEBHOOK_v1
import { requireAuth } from "./platform/auth";
import { BUILD_TAG, CODE_VERSION, COMMIT_SHA } from "./platform/buildInfo"; // BI_SERVER_BUILD_TRUTH_v18
import { env } from "./platform/env";
import { errorHandler } from "./platform/errorHandler";
import healthRoutes from "./platform/healthRoutes";
import { idempotency } from "./platform/idempotency";
import { logger } from "./platform/logger";
import metricsRoutes from "./platform/metricsRoutes";
import { requestId } from "./platform/requestId";
import { badRequest } from "./utils/apiResponse";
import { FIXED_ALLOWED_ORIGINS, configuredOrigins, isAllowedOrigin } from "./platform/corsOrigins";
import { httpLogger } from "./utils/httpLogger";
// BI_V1_FINAL_v47 — lender direct API + bi_notes
import biLenderApiRoutes from "./routes/biLenderApiRoutes";
import biLenderOpenApi from "./routes/biLenderOpenApi"; // BI_SERVER_BLOCK_69_LENDER_OPENAPI_SPEC_v1
import biApplicantOtpRoutes from "./routes/biApplicantOtpRoutes";
import biApplicantDeviceSignInRoutes from "./routes/biApplicantDeviceSignInRoutes"; // BI_SERVER_APPLICANT_FACE_ID_v300
import biApplicantPasskeyRoutes from "./routes/biApplicantPasskeyRoutes"; // BI_SERVER_BLOCK_v601
import biApplicantMessageRoutes from "./routes/biApplicantMessageRoutes"; // BI_SERVER_BLOCK_v607
// BI_SERVER_BLOCK_v230_DEFER_DOCS_AND_SMS_REMINDERS_v1
import biApplicantDocFlowRoutes from "./routes/biApplicantDocFlowRoutes";
// BI_CLIENT_SUBMIT_v25
import biApplicantSubmitRoutes from "./routes/biApplicantSubmitRoutes";
// BI_QUESTION_BANK_v24
import biApplicantQuestionRoutes from "./routes/biApplicantQuestionRoutes";
// BI_CLIENT_SELECTION_v23
import biApplicantSelectionRoutes from "./routes/biApplicantSelectionRoutes";
// BI_CLIENT_PROFILE_v22
import biApplicantProfileRoutes from "./routes/biApplicantProfileRoutes";
import biApplicantDashboardRoutes from "./routes/biApplicantDashboardRoutes"; // BI_SERVER_APPLICANT_DASHBOARD_v1
// BI_SERVER_PUSH_TOKENS_v159
import biClientPushRoutes from "./routes/biClientPushRoutes";
// BI_CLIENT_CONTRACT_ROUTES_v21
import biApplicantContractRoutes from "./routes/biApplicantContractRoutes";
import biSmsInboundRoutes from "./routes/biSmsInboundRoutes";
import biCarrierHealthRoutes from "./routes/biCarrierHealthRoutes";
import { startCarrierHealthJob, getCarrierHealth } from "./services/carrierHealthService";
import { workersEnabled } from "./workers/workersSwitch"; // BI_SERVER_BLOCK_v475_ONE_WORKER_SWITCH
// BI_SERVER_BLOCK_v382_SUBMIT_SMS_AND_REMINDER_SIMPLIFY_v1 —
// Path A (docReminderService) deleted. The 07:00 MT M-F cron in
// biJobs.ts:runDocsReminderCronTick is now the sole doc-reminder
// path. See block intent for rationale.

import biNotesRoutes from "./routes/biNotesRoutes";
import biInternalServiceRoutes from "./routes/biInternalServiceRoutes"; // BI_SERVER_v789 [31]
import biCompanyActivityRoutes from "./routes/biCompanyActivityRoutes"; // BI_SERVER_v789 [89]
import biContactMergeRoutes from "./routes/biContactMergeRoutes"; // BI_SERVER_v789 [90]
// BI_PGI_ALIGNMENT_v56
import biAdminLenderRoutes from "./routes/biAdminLenderRoutes";
import biContactFormRoutes from "./routes/biContactFormRoutes";
import { fieldPublicRouter, fieldStaffRouter, startFieldFollowUpJob } from "./routes/biFieldRepRoutes"; // BI_SERVER_FIELD_REPS_v1
import biNaicsRoutes from "./routes/biNaicsRoutes";
import biScoreRoutes from "./routes/biScoreRoutes";
import { apiTimeoutGuard } from "./middleware/apiTimeoutGuard";
import { apiErrorBoundary } from "./middleware/apiErrorBoundary";
import biLenderApplicationCreate from "./routes/biLenderApplicationCreate.js";
import biLenderApplicationDetail from "./routes/biLenderApplicationDetail.js";
// BI_SERVER_BLOCK_v268_CLEANUP_v1 — D-3: import removed with the dead mount.
// The biLenderAuthRoutes module is kept in src/routes/ for now; another
// cleanup pass can delete the file if no test still imports it.

const app = express();
// BI_BOOT_FIX_v60 — Azure App Service is behind a reverse proxy. Without
// this, req.ip resolves to the proxy and rate limiting / IP throttling
// collapse all clients into one bucket.
app.set("trust proxy", 1);
app.use(apiTimeoutGuard);

app.use(requestId);
app.use(idempotency);

const limiter = rateLimit({
  windowMs: 60 * 1000,
  // v758 — raised 100 -> 600/min. trust proxy is set so this is per client IP;
  // 100 was too tight for the staff portal, whose dashboard fires several BI
  // widget calls (+ their preflights) on load, tripping 429s. 600/min is still
  // a safe abuse ceiling for an authenticated B2B portal.
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  // BI_BOOT_FIX_v60 — Azure health probes are aggressive. Without skipping
  // /health and /metrics they consume the global 100/min budget and Azure's
  // own probes return 429, triggering App Service to mark the instance
  // unhealthy. Real clients also get 429s during health-check storms.
  skip: (req) => req.path === "/health" || req.path === "/" || req.path.startsWith("/metrics"),
  keyGenerator: rateLimitKeyFromRequest,
});

const spamThrottle = new Map<string, number>();
// BI_BOOT_FIX_v60 — prune entries older than 60s every 60s so the Map can't
// grow unbounded. Was a slow memory leak proportional to unique submitter IPs.
setInterval(() => {
  const cutoff = Date.now() - 60_000;
  for (const [k, ts] of spamThrottle) if (ts < cutoff) spamThrottle.delete(k);
}, 60_000).unref();

// BI_SERVER_v789_CORS - exact-origin allowlist (src/platform/corsOrigins.ts).
// Replaces the v62 fallback list, the v222 *.azurestaticapps.net wildcard and
// the native-app set (ionic://, http://localhost in production). Requests with
// no Origin (server-to-server) still pass.
logger.info(
  { fixed: FIXED_ALLOWED_ORIGINS.length, env_added: configuredOrigins().length, env: env.NODE_ENV },
  "CORS exact-origin allowlist loaded",
);
const biCors = cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true); // non-browser / same-origin
    if (isAllowedOrigin(origin)) return cb(null, true);
    // Not allowed: answer without CORS headers (the browser blocks it) rather
    // than throwing, so the Origin is never echoed into an error body.
    return cb(null, false);
  },
  credentials: true,
  // v758 — cache preflights for 24h so browsers stop re-sending an OPTIONS
  // before every cross-origin call (was ~1 preflight per request, doubling
  // traffic and consuming the rate-limit budget).
  maxAge: 86400,
});

// BI_BOOT_FIX_v60 — log every request, including PGI webhooks (raw body).
// Logger must come before pgiWebhookRoutes so its req.id is available to the
// webhook handler's logs.
app.use(httpLogger);
// Webhook (raw body) — must be before express.json
app.use(pgiWebhookRoutes);
// BI_SENDGRID_EVENT_WEBHOOK_v1 - MUST be before express.json: signature verification needs the
// exact raw bytes, and re-serialised JSON never matches. Public by design -
// SendGrid cannot authenticate; the ECDSA signature is the auth.
app.use(biSendgridWebhookRoutes);
app.use(biUnipileWebhookRouter); // BI_SERVER_UNIPILE_v1 - raw body for the Unipile signature, before express.json
// BI_SERVER_UNIPILE_v1 - video uploads for LinkedIn video messages are up to 20 MB (about 27 MB as base64).
const jsonDefault = express.json({ limit: "10mb" });
const jsonVideo = express.json({ limit: "30mb" });
app.use((req, res, next) => (req.method === "POST" && req.path === "/api/v1/bi/unipile/videos" ? jsonVideo : jsonDefault)(req, res, next));
app.use(limiter);
app.use(helmet());
app.use(compression());
// BI_SERVER_v789_INTERNAL_AUTH - the API docs are staff-only.
app.use("/docs", requireAuth, swaggerUi.serve, swaggerUi.setup(openApiSpec));
app.use("/health", biCors, healthRoutes); // BI_SERVER_BLOCK_v222_CORS_AZURESTATICAPPS_AND_HEALTH_v1

// BI_SERVER_BLOCK_v376_AZURE_HEALTH_AND_BOOT_v1 — Azure App Service Linux's
// default Health Check probe path is "/" when the operator enables Health
// check in App Service > Configuration > General Settings but leaves the
// path field on default. Without this handler GET / returns 404 from
// Express's catch-all, every Azure probe fails, the instance is marked
// Degraded, and after 230s with no Healthy instance Azure stops the
// container with "ContainerTimeout — container did not start within
// expected time limit of 230s". This handler returns 200 immediately
// with minimal payload and the same build-tag info as /health.
app.get("/", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "bi-server",
    build: BUILD_TAG,
    sha: COMMIT_SHA,
    codeVersion: CODE_VERSION,
    uptime_s: Math.round(process.uptime()),
    ts: new Date().toISOString(),
  });
});

app.use(metricsRoutes);
if (env.NODE_ENV !== "production") app.use(morgan("dev"));

// Spam throttle for /pgi-intake
app.use("/api/v1", (req, res, next) => {
  if (req.path !== "/pgi-intake" || req.method !== "POST") {
    return next();
  }

  const throttleKey = `${req.ip}:${String(req.body?.email ?? "")}`;
  const now = Date.now();
  const lastSeen = spamThrottle.get(throttleKey) ?? 0;

  if (now - lastSeen < 5000) {
    return badRequest(res, "Too many submissions");
  }

  spamThrottle.set(throttleKey, now);
  return next();
});

// Public, unauthenticated BI endpoints — BI_HARD_ISOLATION_v59: must carry biCors.
// /api/v1/otp/{request,verify} live in biAuthRoutes and are called cross-origin
// from the public website + the OTP-gated lender/referrer portals. Without
// biCors the preflight returns no Access-Control-Allow-Origin and Chrome
// blocks every call.
// BI_SERVER_ASSET_ABOVE_ALL_AUTH_MOUNTS_v14 - marketing email images are
// fetched by mail clients and image proxies that send no Authorization header.
// This MUST stay above every mount carrying requireAuth on BOTH "/api/v1" and
// "/api/v1/bi" - Express matches on prefix, so the shorter path catches this
// route too. v13 only cleared the "/api/v1/bi" mounts and the 401 survived.
app.use("/api/v1/bi/marketing", biCors, biMarketingEmailAssetPublicRouter);

// BI_SERVER_EMAIL_LOGO_v24 - public brand asset; keep above every matching
// requireAuth mount so mail clients and image proxies can fetch it unauthenticated.
app.use("/api/v1/bi", biCors, kbPublicRouter); // BI_SERVER_PGI_KB_v1 - the public knowledge base on boreal.insure/questions
app.use("/api/v1/bi", biCors, pgiPackPublicRouter); // BI_SERVER_PGI_PACK_v1 - the tracked pack page
app.use("/api/v1/bi", biCors, pgiRegisterPublicRouter); // BI_SERVER_PGI_REGISTER_v1 - read-only register (private link) and partner intake
app.use("/api/v1/bi", biCors, biPublicBrandRoutes);
app.use("/api/v1/bi", biCors, biVisitorTrackRoutes); // BI_SERVER_BLOCK_v568 - public journey collector

// BI_SERVER_BUILD_TRUTH_v18 - public and above all matching auth middleware.
app.use("/api/v1", biCors, biInternalBuildRoutes);
app.use("/api/v1/bi", biCors, biInternalBuildRoutes);
// BI_SERVER_v789 [31] - BF-Server service-only router (requireBfServiceToken inside).
// Above every staff requireAuth mount on /api/v1/bi so service tokens reach it.
app.use("/api/v1/bi/internal", biCors, biInternalServiceRoutes);

app.use("/api/v1", biCors, chatRoutes);
app.use("/api/v1", biCors, mayaAnalyticsRoutes);
app.use("/api/v1", biCors, intakeRoutes);
app.use("/api/v1", biCors, biAuthRoutes);
app.use("/api/v1", biCors, biPublicApplicationRoutes);
app.use("/api/v1", biCors, biQuoteRoutes);
// BI_SERVER_BLOCK_v223_LENDER_CARRIER_FORWARDING_v1 — biLenderApplicationCreate handles POST /api/v1/lender/applications
// with the nested body the OTP-authenticated lender form sends. It MUST be
// mounted before biLenderApiRoutes (whose POST /lender/applications expects a
// flat body and runs pgiScore), otherwise Express resolves to the wrong handler.
app.use(biLenderApplicationCreate);
app.use("/api/v1", biCors, biLenderApiRoutes);
app.use("/api/v1", biCors, biLenderOpenApi); // BI_SERVER_BLOCK_69_LENDER_OPENAPI_SPEC_v1
app.use("/api/v1", biCors, biApplicantOtpRoutes);
app.use("/api/v1", biCors, biApplicantDeviceSignInRoutes); // BI_SERVER_APPLICANT_FACE_ID_v300
app.use("/api/v1", biCors, biApplicantPasskeyRoutes); // BI_SERVER_BLOCK_v601
app.use("/api/v1", biCors, biApplicantMessageRoutes); // BI_SERVER_BLOCK_v607
// BI_SERVER_REFERRAL_FROM_BF_v1 - biReferrerRoutes unmounted (referrals now handled in BF).
// BI_SERVER_BLOCK_v242_PIPELINE_AND_REMINDERS_v1 — cron-triggered job
// endpoints. Mounted under /api/v1 alongside other public routes; auth
// is enforced per-route via JOB_AUTH_TOKEN bearer (see biJobs.ts).
app.use("/api/v1", biCors, biJobs);
// BI_SERVER_v784_STAFF_ONLY_AUTH - no mount-level requireAuth on the bare
// "/api/v1" prefix: it ran for every later /api/v1 request and blocked the
// applicant and contact-form routes mounted below. biScoreRoutes applies
// requireAuth on each of its own routes.
app.use("/api/v1", biCors, biScoreRoutes);

// BI_SERVER_v784_STAFF_ONLY_AUTH - requireAuth is staff-only now, so routers
// that authenticate lenders and applicants with their own tokens must sit
// above the staff mounts on "/api/v1/bi" or those tokens get 403.
// BI_V1_FINAL_v47 - lender direct API (authLender per route: lender JWT or API key).
app.use("/api/v1/bi", biCors, biLenderApiRoutes);
// Legacy applicant draft/submit (tokens from /api/v1/otp/verify) - per-route requireAnyAuth.
app.use("/api/v1/bi", biCors, biAppApplicantRoutes);

// BI_SERVER_v789_NAICS_PUBLIC - the public NAICS lookup must sit above the
// staff-only requireAuth mount on "/api/v1/bi" (it used to be mounted after
// it, so every anonymous lookup got 401). Rate limited per client IP.
const naicsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKeyFromRequest,
});
app.use("/api/v1/bi/naics", naicsLimiter);
app.use("/api/v1/bi", biCors, biNaicsRoutes); // public NAICS lookup

// Authenticated BI endpoints — every BI route lives under /api/v1/bi
app.use("/api/v1/bi", biCors, biRateLimiter, enforceBIPrefix, requireAuth, biRoutes);
// BI_SERVER_BLOCK_v262_CARRIER_PATH_E2E_FIX_v3 — Removed the duplicate
// biPublicApplicationRoutes mount under /api/v1/bi. It was shadowing
// biApplicationRoutes' staff GET /applications/:id (line 218): both
// routers have a /applications/:something route, Express picks the
// first mounted, and the public handler queried by public_id (6-char
// code) instead of UUID, returning 404 for every staff portal app
// detail load. The public flow is still reachable at its primary
// mount at /api/v1 (line 201).
// BI_SERVER_BLOCK_v248_APPLICATIONS_FROM_BF_v1 — service-JWT-authed BF→BI handoff.
// Mounted alongside the public flow so it gets the same CORS + rate-limit guards.
app.use("/api/v1/bi", biCors, biRateLimiter, enforceBIPrefix, biApplicationsFromBfRoutes);

// BI_SERVER_BLOCK_v249_DOCS_FROM_BF_v1 — service-JWT-authed doc mirror.
app.use("/api/v1/bi", biCors, biRateLimiter, enforceBIPrefix, biDocumentsFromBfRoutes);
// BI_SERVER_BLOCK_v418_COMPANIES_BY_IDS_FROM_BF — service-JWT-authed company lookup for BF lender import.
app.use("/api/v1/bi", biCors, biRateLimiter, enforceBIPrefix, biCompaniesFromBfRoutes);
// BI_SERVER_BLOCK_v250_MAYA_STAFF_PIPELINE_QUERY_v1 — service-JWT-authed Maya staff query endpoint.
app.use("/api/v1/bi", biCors, biRateLimiter, enforceBIPrefix, biMayaStaffRoutes);
app.use("/api/v1/bi", biCors, biRateLimiter, enforceBIPrefix, requireAuth, biApplicationRoutes);
app.use("/api/v1/bi", biCors, biRateLimiter, enforceBIPrefix, requireAuth, biEventsRoutes);
// BI_BLOCK_1_21_DOC_POLICY_OCR_BISERVER — biDocumentRoutes serves both per-
// application document handlers (under /applications/:id/...) AND the
// required-doc catalog (under /required-documents). Mount both places.
app.use("/api/v1/bi/applications", requireAuth, biDocumentRoutes);
app.use("/api/v1/bi/applications", requireAuth, biApplicationDetailRoutes);
app.use("/api/v1/bi", requireAuth, biDocumentRoutes);
app.use("/api/v1/bi/documents", requireAuth, biDocumentRoutes);
app.use("/api/v1/bi/commissions", requireAuth, biCommissionRoutes);
// BI_SERVER_BLOCK_v267_CRM_REPORTS_MOUNT_ALIGNMENT_v1
// biCrmRoutes' internal paths already include /crm/* — mounting at
// /api/v1/bi/crm doubled the prefix to /api/v1/bi/crm/crm/*.
// BF-portal calls /api/v1/bi/crm/contacts and friends; mount at /api/v1/bi
// so the absolute URL matches the router's path.
app.use("/api/v1/bi", requireAuth, biCrmHistoryRoutes); // BI_SERVER_CRM_HISTORY_RECYCLE_v1
app.use("/api/v1/bi", requireAuth, biActivityPreviewRoutes); // BI_SERVER_ACTIVITY_PREVIEWS_v1
app.use("/api/v1/bi", requireAuth, biIntegrationErrorRoutes); // BI_SERVER_INTEGRATION_ERRORS_v1
app.use("/api/v1/bi", requireAuth, biCrmRoutes);
app.use("/api/v1/bi", requireAuth, biCompanyActivityRoutes); // BI_SERVER_v789 [89] staff-only per route
app.use("/api/v1/bi", requireAuth, biContactMergeRoutes); // BI_SERVER_v789 [90] staff-only per route
app.use("/api/v1/bi", requireAuth, biContactAnalyticsRoutes); // BI_SERVER_CONTACT_ANALYTICS_v271
app.use("/api/v1/bi", requireAuth, biEngagementRoutes); // BI_SERVER_ENGAGEMENT_v1 - PGI outreach tracking
app.use("/api/v1/bi", requireAuth, kbStaffRouter); // BI_SERVER_PGI_KB_v1 - review and publish answers
app.use("/api/v1/bi", requireAuth, pgiPackStaffRouter); // BI_SERVER_PGI_PACK_v1
app.use("/api/v1/bi", requireAuth, pgiRegisterStaffRouter); // BI_SERVER_PGI_REGISTER_v1 - register of firms we introduced
app.use("/api/v1/bi", biCors, express.json(), biLinkedInEventRegistrations); // BI_SERVER_MARKETING_EVENTS_LINKEDIN_v1 - service JWT, before staff auth
app.use("/api/v1/bi", biCors, express.json(), biLinkedInServiceRouter); // BI_SERVER_LINKEDIN_CONNECT_v1 - service JWT, before staff auth
app.use("/api/v1/bi", requireAuth, biLinkedInConnectRouter); // BI_SERVER_LINKEDIN_CONNECT_v1 - staff
app.use("/api/v1/bi", requireAuth, biUnipileRouter); // BI_SERVER_UNIPILE_v1 - staff
app.use("/api/v1/bi", requireAuth, biWidgetRouter); // BI_SERVER_MARKETING_WIDGET_v1 - staff
app.use("/api/v1/bi", requireAuth, marketingEventsRouter); // BI_SERVER_MARKETING_EVENTS_v1 - events Tony works, people met, follow-ups
app.use("/api/v1/bi", requireAuth, biFlowRoutes); // BI_SERVER_EMAIL_FLOWS_v1 - email flows (open / click decides the next email)
app.use("/api/v1/bi", requireAuth, biCustomFieldsRoutes); // BI_SERVER_CUSTOM_FIELDS_v1 - staff; Admins change fields
app.use("/api/v1/bi", requireAuth, biLeadScoresRoutes); // BI_SERVER_LEAD_SCORES_v1
// BI_SERVER_v856_CRM_UNIFY - shared CRM features (same contract as BF-Server), loaded on first use so server start-up
// does not grow: only /api/v1/bi/crm/unified/* requests reach it.
app.use("/api/v1/bi", requireAuth, (req, res, next) => {
  if (!req.path.startsWith("/crm/unified")) return next();
  import("./routes/biCrmUnifyRoutes").then((m) => m.default(req, res, next)).catch(next);
});
// BI_EMAIL_ASSET_UPLOAD_v1 - email clients fetch image assets without bearer authentication.
// BI_SERVER_BLOCK_BI_ROUND8_MARKETING_v1
app.use("/api/v1/bi/marketing", requireAuth, biMarketingEmailAssetUploadRouter);
app.use("/api/v1/bi/marketing", requireAuth, biMarketingRoutes);
// BI_EMAIL_COMPOSER_COMPAT_v1 - mounted first so composer-specific paths win.
app.use("/api/v1/bi/marketing", requireAuth, biMarketingEmailCompatRoutes);
app.use("/api/v1/bi/marketing", requireAuth, biMarketingEmailRoutes);
app.use("/api/v1/bi/marketing", requireAuth, biSequencesRoutes);
// BI_SERVER_BLOCK_v257_STAFF_DIRECTORY_v1
app.use("/api/v1/bi/staff", requireAuth, biStaffRoutes);
// BI_SERVER_BLOCK_v251_OUTREACH_CRM_v1 — outreach endpoints under /api/v1/bi/crm/outreach/*.
// Router has its own requireAuth so we mount at /api/v1/bi to get clean internal paths.
app.use("/api/v1/bi", biCors, biOutreachCrmRoutes); // BI_SERVER_BLOCK_v347 — explicit CORS (was relying on prefix fall-through)
app.use("/api/v1/bi", biCors, biListImportRoutes); // BI_SERVER_LIST_IMPORT_v1 - prospect lists (companies + people) as JSON

// BI_SERVER_BLOCK_v268_CLEANUP_v1 — D-1: removed dead mount. The working
// mount at /api/v1 (line 221) handles /referrer/otp/* and friends; the
// mount under /api/v1/bi/referrers produced /api/v1/bi/referrers/referrer/*
// URLs that no client calls.
app.use("/api/v1/bi", requireAuth, biLenderRoutes);
// BI_SERVER_BLOCK_v267_CRM_REPORTS_MOUNT_ALIGNMENT_v1
// Same double-prefix pattern: router has /reports/summary, mount used
// to be /api/v1/bi/reports → effective /api/v1/bi/reports/reports/summary.
// BF-portal calls /api/v1/bi/reports/summary.
app.use("/api/v1/bi", requireAuth, biReportRoutes);
app.use("/api/v1/bi/policies", requireAuth, biPolicyRoutes);
app.use("/api/v1/bi/payouts", requireAuth, biPayoutRoutes);
app.use("/api/v1/bi/underwriting", requireAuth, biUnderwritingRoutes);

// BI_HARDENING_v44 — Quote estimate endpoint is PUBLIC per BI-1 (ruling 7).
// No requireAuth — the calculator must work for unauthenticated visitors.
// BI_SERVER_BLOCK_v268_CLEANUP_v1 — D-2: removed dead mount. The working
// mount at /api/v1 (line 213) handles /quote/calculate; this second
// mount produced /api/v1/bi/quote/quote/calculate — dead.

// BI_V1_FINAL_v47 - lender direct API: mounted above the staff mounts (v784).
// BI_V1_FINAL_v47 — application-scoped notes (BI silo).
app.use("/api/v1/bi/applications/:id/notes", requireAuth, biNotesRoutes);
// BI_APOLLO_REMOVAL_v1 - Apollo retired. The unauthenticated webhook that
// sat here was an open endpoint for a service we no longer use.
// BI_PGI_ALIGNMENT_v56
app.use("/api/v1/bi", requireAuth, biAdminLenderRoutes);
app.use("/api/v1/bi", requireAuth, fieldStaffRouter); // BI_SERVER_FIELD_REPS_v1 - staff: reps and their contacts
app.use("/api/v1", biContactFormRoutes);  // public — no auth
app.use("/api/v1", biCors, fieldPublicRouter); // BI_SERVER_FIELD_REPS_v1 - the rep's page (PIN), email-open tracking

app.use(errorHandler);

// BI_BOOT_FIX_v60 — outer 30-second hard timeout on the entire bootstrap.
// Previously, if pg.Pool hung on TCP connect (no DATABASE_URL, wrong host,
// firewall block) every step of bootstrap would wait forever, the log stream
// went silent, and Azure showed "No new trace in past N min(s)" for 20+ min.
const BOOTSTRAP_TIMEOUT_MS = 30_000;
function bootstrapDeadline<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("bootstrap deadline exceeded")), BOOTSTRAP_TIMEOUT_MS),
    ),
  ]);
}

// BI_SERVER_v789_PGI_MODE_LOG - matches pgiAdapter.ts: USE_PGI_STUB unset with
// NODE_ENV=production means STUB=false, i.e. live carrier calls.
export const PGI_STUB_UNSET_IN_PRODUCTION_WARNING =
  "[v375] WARN: USE_PGI_STUB is unset in production. pgiAdapter runs in LIVE mode " +
  "(real PGI API at PGI_BASE_URL, needs PGI_API_KEY). Set USE_PGI_STUB=true for stub responses, " +
  "or USE_PGI_STUB=false to make live mode explicit and silence this warning.";

/**
 * Boot-time PGI mode check (v375 matrix, production only):
 *   USE_PGI_STUB=true                       -> warn, stub responses
 *   USE_PGI_STUB unset                      -> warn, pgiAdapter runs LIVE
 *   USE_PGI_STUB=false, PGI creds missing   -> fatal (exit 1)
 *   USE_PGI_STUB=false, PGI creds present   -> nothing
 */
export function pgiBootCheck(e: NodeJS.ProcessEnv): { warn?: string; fatal?: string } {
  if (e.NODE_ENV !== "production") return {};
  if (e.USE_PGI_STUB === "true") {
    return {
      warn:
        "[v375] WARN: USE_PGI_STUB=true in production - stub responses active. " +
        "OK for launch testing; set USE_PGI_STUB=false when ready to use the real PGI carrier.",
    };
  }
  if (e.USE_PGI_STUB !== "false") return { warn: PGI_STUB_UNSET_IN_PRODUCTION_WARNING };
  if (!e.PGI_API_KEY || !e.PGI_BASE_URL) {
    return {
      fatal:
        "[v375] FATAL: USE_PGI_STUB=false but PGI_API_KEY and/or PGI_BASE_URL is missing. " +
        "Either set the carrier credentials, or set USE_PGI_STUB=true to use stub responses.",
    };
  }
  return {};
}

export async function bootstrap() {
  logger.info("BI bootstrap start");
  try {
    await bootstrapDeadline(bootstrapInner());
    logger.info("BI bootstrap complete");
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : err }, "BI bootstrap aborted (non-blocking)");
  }
}

async function bootstrapInner() {
  // BI_SERVER_BLOCK_v375_V362_SOFTEN_v1 — pre-fix this block exited on
  // USE_PGI_STUB=true in production, but during launch testing the
  // operator deliberately holds USE_PGI_STUB=true so the server returns
  // stub PGI responses (no real carrier traffic). Azure was restarting
  // the container every ~10-20 min, OTP intermittently went "Load
  // failed" because requests hit a dead bi-server between restarts.
  // Post-fix matrix:
  //   USE_PGI_STUB=true   in prod -> WARN, boot continues (test mode)
  //   USE_PGI_STUB unset  in prod -> WARN, boot continues (pgiAdapter: LIVE mode)
  //   USE_PGI_STUB=false  in prod, missing PGI creds -> FATAL, exit
  //   USE_PGI_STUB=false  in prod, creds present -> boot continues (real PGI)
  const pgiCheck = pgiBootCheck(process.env);
  // eslint-disable-next-line no-console
  if (pgiCheck.warn) console.warn(pgiCheck.warn);
  if (pgiCheck.fatal) {
    // eslint-disable-next-line no-console
    console.error(pgiCheck.fatal);
    process.exit(1);
  }
  // BI_BOOT_FIX_v61 — fast DB probe. If the DB isn't reachable in 5s, skip
  // migrations entirely and log loudly. The HTTP server still starts so
  // /health stays answering 200 from healthRoutes (which doesn't touch DB).
  let dbUp = false;
  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("DB_PROBE_TIMEOUT_5s")), 5000),
      ),
    ]);
    dbUp = true;
    logger.info("BI DB probe ok");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err: message }, "BI DB probe failed — migrations + ad-hoc DDL skipped");
    // eslint-disable-next-line no-console
    console.error("⚠️ BI DB unreachable on boot:", message);
  }

  if (!dbUp) {
    // Skip every step that needs the pool.
    return;
  }

  // BI_SERVER_BLOCK_v306_V301_DEFENSIVE_BOOT_ENSURE_v1 — runs BEFORE
  // runMigrations so the BI CRM contacts query never 500s with
  // "column c.converted_to_company_id does not exist" regardless of
  // whether v301 applied, whether a later migration regressed the
  // schema, or whether the migration runner threw on an earlier file.
  // Idempotent IF NOT EXISTS; safe to run on every boot.
  //
  // Wrapped in its own try/catch so any failure here doesn't block the
  // existing runMigrations + ad-hoc DDL flow that follows.
  try {
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'bi_contacts'
            AND column_name = 'converted_to_company_id'
        ) THEN
          ALTER TABLE bi_contacts
            ADD COLUMN converted_to_company_id UUID NULL;
        END IF;
      END $$;
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_bi_contacts_converted_to_company_id
        ON bi_contacts (converted_to_company_id)
        WHERE converted_to_company_id IS NOT NULL;
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bi_user_send_quotas (
        user_id          UUID PRIMARY KEY,
        daily_limit      INTEGER NOT NULL DEFAULT 0,
        sent_today       INTEGER NOT NULL DEFAULT 0,
        quota_date       DATE NOT NULL DEFAULT CURRENT_DATE,
        window_start_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_bi_user_send_quotas_window
        ON bi_user_send_quotas (window_start_at);
    `);

    // BI_SERVER_BLOCK_v320_LAUNCH_RESCUE_v1
    await runSchemaRescue();
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "BI v301 defensive ensure failed (non-blocking)",
    );
  }

  try {
    // BI_SERVER_BLOCK_v376_AZURE_HEALTH_AND_BOOT_v1 — env.DATABASE_URL is
    // optional in env.ts (soft validation per v62). The previous non-null
    // assertion (env.DATABASE_URL!) threw a TypeError when it was actually
    // unset, which surfaced in logs as the opaque "BI database
    // initialization failed (non-blocking)" — operator could not tell from
    // that message whether it was a missing env var, a network issue, or
    // a SQL error. Replace with an explicit guard.
    if (!env.DATABASE_URL) {
      logger.error("BI DATABASE_URL is unset — skipping migrations. Set it in Azure App Service > Configuration > Application Settings.");
      return;
    }
    await runMigrations(env.DATABASE_URL);

    // v344: parallel DDL — these are all IF NOT EXISTS / idempotent.
    // Cuts cold-start from ~20min to ~30s on Azure small DB plans.
    await Promise.all([
      pool.query("CREATE EXTENSION IF NOT EXISTS pgcrypto;"),
      pool.query(`
      CREATE TABLE IF NOT EXISTS contact_leads (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company TEXT,
        first_name TEXT,
        last_name TEXT,
        email TEXT,
        phone TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `),
      pool.query(`
      CREATE TABLE IF NOT EXISTS referrers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company TEXT NOT NULL,
        first_name TEXT,
        last_name TEXT,
        email TEXT,
        phone TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `),
      pool.query(`
      CREATE TABLE IF NOT EXISTS referrals (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        referrer_id UUID REFERENCES referrers(id),
        company TEXT,
        first_name TEXT,
        last_name TEXT,
        email TEXT,
        phone TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `),
      pool.query(`
      CREATE TABLE IF NOT EXISTS lenders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT UNIQUE NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `),
      pool.query(`
      CREATE TABLE IF NOT EXISTS lender_uploads (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        lender_id UUID REFERENCES lenders(id),
        filename TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `),
      pool.query(`
      CREATE TABLE IF NOT EXISTS pgi_applications (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        data JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `),
      pool.query("ALTER TABLE pgi_applications ADD COLUMN IF NOT EXISTS data JSONB"),
      // BI_CRM_DELETE_BOOT_DDL_v1
      // bi_marketing_send_recipients.contact_id was created with no ON DELETE
      // rule, so it defaults to NO ACTION and blocks deleting any contact who
      // has ever been in a marketing send. Every other FK to bi_contacts
      // cascades. Applied here rather than as a migration because
      // runMigrations reads src/db/migrations by relative path and the build
      // does not copy that directory into dist.
      pool.query(`
        DO $$
        DECLARE fk TEXT;
        BEGIN
          SELECT con.conname INTO fk
            FROM pg_constraint con
            JOIN pg_class rel  ON rel.oid  = con.conrelid
            JOIN pg_class frel ON frel.oid = con.confrelid
           WHERE rel.relname  = 'bi_marketing_send_recipients'
             AND frel.relname = 'bi_contacts'
             AND con.contype  = 'f'
             AND con.confdeltype <> 'c'
           LIMIT 1;
          IF fk IS NOT NULL THEN
            EXECUTE format('ALTER TABLE bi_marketing_send_recipients DROP CONSTRAINT %I', fk);
            ALTER TABLE bi_marketing_send_recipients
              ADD CONSTRAINT bi_marketing_send_recipients_contact_id_fkey
              FOREIGN KEY (contact_id) REFERENCES bi_contacts(id) ON DELETE CASCADE;
          END IF;
        END $$;
      `),
    ]);

    // v340: isolate each job so one failure doesn't poison its siblings,
    // and run schemaRescue once more so any column gap is patched before the
    // request cycle begins.
    try { await runSchemaRescue(); } catch (e) { logger.warn({ err: String(e) }, "post-init schemaRescue threw (non-blocking)"); }
    // BI_SERVER_BLOCK_v472_WORKER_SWITCH_v1 - no scheduled jobs on the staging slot
    if (!workersEnabled()) logger.warn("BI scheduled jobs disabled by BI_WORKERS_ENABLED");
    else for (const [name, fn] of [
      ["premiumAccrual",   startPremiumAccrualJob],
      ["purge",            startPurgeJob],
      // BI_SERVER_BLOCK_v382_SUBMIT_SMS_AND_REMINDER_SIMPLIFY_v1 —
      // ["docReminder", startDocReminderJob] removed; Path A deleted.
      ["docsReminderCron", startDocsReminderCronJob],
      // BI_SERVER_BLOCK_v376_AZURE_HEALTH_AND_BOOT_v1 — startCarrierHealthJob
      // was imported on line 74 but never started. getCarrierHealth() reads
      // state that runCarrierHealthTick() populates, so without the job
      // running the carrier-health dashboard endpoint always reflected a
      // stale/initial state (no submissions tracked).
      ["carrierHealth",    startCarrierHealthJob],
      ["companyFromEmail", startCompanyFromEmailJob], // BI_SERVER_COMPANY_FROM_EMAIL_v1
      ["fieldFollowUp",    startFieldFollowUpJob], // BI_SERVER_FIELD_REPS_v1 - the 72-hour follow-up text
      ["kbBatch",          startKbBatchJob], // BI_SERVER_PGI_KB_v1 - new questions to PGI America every 20 minutes
      ["registerWeekly",   startRegisterWeeklyJob], // BI_SERVER_REGISTER_WEEKLY_v1 - Friday registration email to PGI America
    ] as const) {
      try { fn(); } catch (e) {
        logger.error({ job: name, err: e instanceof Error ? e.message : String(e) }, "BI job start failed (non-blocking)");
      }
    }
    logger.info("BI bootstrap migrations + jobs started");
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      "BI database initialization failed (non-blocking)",
    );
  }
}

export default app;

// BI_SERVER_BLOCK_v212_SUBMIT_GUARDS_v1
app.use(biLenderApplicationDetail);
// BI_SERVER_BLOCK_v263_APPLICANT_DOC_FLOW_MOUNT_FIX_v1
// The router declares its routes as /applicants/... (no /api/v1 prefix).
// BI-Website BASE = ${origin}/api/v1, so the website calls
// /api/v1/applicants/applications/:publicId/defer-docs and
// /api/v1/applicants/me/pending-application. Without the /api/v1 mount
// prefix every call 404s. Adding biCors so cross-origin preflight from
// www.boreal.insure passes (this endpoint is public-facing).
app.use("/api/v1", biCors, biApplicantDocFlowRoutes); // BI_SERVER_BLOCK_v230_DEFER_DOCS_AND_SMS_REMINDERS_v1
app.use("/api/v1", biCors, biApplicantSubmitRoutes); // BI_CLIENT_SUBMIT_v25
app.use("/api/v1", biCors, biApplicantQuestionRoutes); // BI_QUESTION_BANK_v24
app.use("/api/v1", biCors, biApplicantSelectionRoutes); // BI_CLIENT_SELECTION_v23
app.use("/api/v1", biCors, biApplicantProfileRoutes); // BI_CLIENT_PROFILE_v22
app.use("/api/v1", biCors, biApplicantDashboardRoutes); // BI_SERVER_APPLICANT_DASHBOARD_v1 - applicant home screen
app.use("/api/v1/bi", biApplicantDashboardRoutes); // BI_SERVER_APPLICANT_DASHBOARD_v1 - staff sign requests (portal BI silo)
app.use("/api/v1", biCors, biClientPushRoutes); // BI_SERVER_PUSH_TOKENS_v159
app.use("/api/v1", biCors, biApplicantContractRoutes); // BI_CLIENT_CONTRACT_ROUTES_v21
app.use(biSmsInboundRoutes);    // BI_SERVER_BLOCK_v234_OPS_HARDENING_v1
// BI_SERVER_BLOCK_BI_CARRIER_HEALTH_MOUNT_FIX_v1 -- router declares
// "/bi/carrier-health" internally; mount must add the /api/v1 prefix or
// the URL is /bi/carrier-health, not /api/v1/bi/carrier-health, and the
// portal 404s every refresh.
app.use("/api/v1", biCarrierHealthRoutes); // BI_SERVER_BLOCK_v234_OPS_HARDENING_v1
// BI_SERVER_BLOCK_v268_CLEANUP_v1 — D-3: removed dead mount. All four
// endpoints (/lender/otp/start, /verify, /me, /applications/mine) are
// already served by biLenderApiRoutes at /api/v1 (line 219), which wins
// by mount order. This mount never served a request.
app.use(apiErrorBoundary);
