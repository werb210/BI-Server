// BI_BOOT_FIX_v63_INDEX — first line BEFORE imports. Anything that
// throws during import after this still leaves a record proving the
// process started. If this line never appears in Azure logs, Azure
// is not running this file at all (check startup-command).

// eslint-disable-next-line no-console
console.log(JSON.stringify({
  level: "info",
  msg: "[BI_BOOT_FIX_v63] node entered dist/index.js",
  ts: new Date().toISOString(),
  build: process.env.BUILD_TAG || "unknown",
  sha: (process.env.COMMIT_SHA || "unknown").slice(0, 8),
  node: process.version,
  pid: process.pid,
  cwd: process.cwd(),
  port_env: process.env.PORT || "(unset, default 8080)",
}));

import "./startup/openaiMigration"; // OPENAI_MODEL_MIGRATION_v1 - must stay the first import
import { startBrmUnsubscribeMove } from "./workers/brmUnsubscribeMove"; // BI_SERVER_MOVE_BRM_UNSUBSCRIBES_v1
import { startCleanTitleNames } from "./workers/cleanTitleNames"; // BI_SERVER_PERSON_NAMES_v1
import app, { bootstrap } from "./server";
import { env } from "./platform/env";
import { logger } from "./platform/logger";
import { pool } from "./db";
import { startMarketingWorker } from "./workers/marketingWorker";
import { startFlowWorker } from "./workers/flowWorker"; // BI_SERVER_EMAIL_FLOWS_v1
import { startLinkedInAutopilot } from "./workers/linkedinAutopilotWorker"; // BI_SERVER_UNIPILE_v1
import { startEngagementWorker } from "./workers/engagementWorker"; // BI_SERVER_ENGAGEMENT_v1
import { startBiSendWorker } from "./services/biMarketingSendRunner";
import { startAbandonedApplicationNudge } from "./workers/abandonedApplicationNudge"; // BI_SERVER_ABANDONED_NUDGE_v1
import { startApplicantStageNotices } from "./workers/applicantStageNotices"; // BI_SERVER_APPLICANT_STAGE_NOTICES_v1
import { startAutomationOutbox } from "./workers/automationOutbox"; // BI_SERVER_AUTOMATION_EVENTS_v1
import { startPartnerStatements } from "./workers/partnerStatements"; // BI_SERVER_PARTNER_STATEMENTS_v1
import { startMailboxHealthRollup } from "./workers/mailboxHealthRollup";
import { startSendgridSuppressionSync } from "./workers/sendgridSuppressionSync"; // BI_SERVER_SENDGRID_SUPPRESSION_SYNC_v721
import { logSendgridWebhookSigningStatus } from "./routes/biSendgridWebhookRoutes";
import { workersEnabled } from "./workers/workersSwitch"; // BI_SERVER_BLOCK_v475_ONE_WORKER_SWITCH
import { assertJwtSecretAtStartup } from "./platform/jwtSecret"; // BI_SERVER_v784_JWT_SECRET

// BI_SERVER_v784_JWT_SECRET - no fallback secret; refuse to start without one.
assertJwtSecretAtStartup();

// eslint-disable-next-line no-console
console.log("BI process start", new Date().toISOString());
logger.info("BI process start");
logger.info("BI init start");

// Fire and forget — bootstrap is internally bounded by a 30s deadline.
bootstrap().catch((err) => {
  logger.error({ err }, "BI DB failed (non-blocking)");
});

const port = Number(env.PORT || "8080");

// eslint-disable-next-line no-console
console.log("Starting BI-Server bootstrap...");

logSendgridWebhookSigningStatus();

const server = app.listen(port, "0.0.0.0", () => {
  // BI_SERVER_BLOCK_v376_AZURE_HEALTH_AND_BOOT_v1 — wrap each worker start
  // in its own try/catch. Previously these three calls ran without
  // isolation and with broken indentation (startSequenceSendWorker at
  // column 0); if any threw synchronously the listener callback errored
  // out, which only logs via uncaughtException — leaving a partially-
  // initialized worker set with no indication of which one failed.
  // BI_SERVER_BLOCK_v475_ONE_WORKER_SWITCH - staging slot sets BI_WORKERS_ENABLED=false
  if (!workersEnabled()) {
    logger.warn("BI workers not started: BI_WORKERS_ENABLED=false");
  } else for (const [name, fn] of [
    ["marketingWorker",     startMarketingWorker],
    ["flowWorker", () => startFlowWorker()],
    ["linkedinAutopilot", () => startLinkedInAutopilot()], // BI_SERVER_UNIPILE_v1
    ["engagementWorker", () => startEngagementWorker()],
    ["mailboxHealthRollup", startMailboxHealthRollup],
    ["sendgridSuppressionSync", startSendgridSuppressionSync],
    ["abandonedApplicationNudge", startAbandonedApplicationNudge], // BI_SERVER_ABANDONED_NUDGE_v1
    ["applicantStageNotices", startApplicantStageNotices], // BI_SERVER_APPLICANT_STAGE_NOTICES_v1
    ["automationOutbox", startAutomationOutbox], // BI_SERVER_AUTOMATION_EVENTS_v1
    ["partnerStatements", startPartnerStatements], // BI_SERVER_PARTNER_STATEMENTS_v1
    ["biSendWorker", () => startBiSendWorker(pool)],
    ["brmUnsubscribeMove", () => startBrmUnsubscribeMove(pool)], // BI_SERVER_MOVE_BRM_UNSUBSCRIBES_v1 - runs once
    ["cleanTitleNames", () => startCleanTitleNames(pool)], // BI_SERVER_PERSON_NAMES_v1 - runs once
  ] as const) {
    try { fn(); } catch (err) {
      logger.error({ worker: name, err: err instanceof Error ? err.message : String(err) }, "BI worker start failed (non-blocking)");
    }
  }
  // BI_SERVER_v856_CRM_UNIFY - once per database (after the migrations have had time to run): every application's
  // directors, partners and guarantors become CRM contacts linked to the company (bi_crm_backfill_runs records it).
  if (workersEnabled()) {
    setTimeout(() => {
      void import("./services/crmUnify/peopleSync")
        .then((m) => m.backfillBiCrmPeopleOnce(pool))
        .catch((err) => logger.warn({ err }, "bi_crm_people_backfill_failed"));
    }, 60_000).unref?.();
  }
  logger.info({ port }, "BI server running");
  // eslint-disable-next-line no-console
  console.log(`[BI_BOOT_FIX_v63] BI server listening on ${port}`);
  // eslint-disable-next-line no-console
  console.log("BI-Server HTTP server ready");
});

// BI_SERVER_v784_PROCESS_EXIT - a listener that cannot bind (port in use,
// permission) leaves a process that answers nothing; exit so the host restarts it.
server.on("error", (err) => {
  logger.error({ err }, "BI server failed to start listening");
  process.exit(1);
});

// Heartbeat so Azure's log stream proves the process is alive even
// when no requests are coming in.
const heartbeat = setInterval(() => {
  logger.info({ uptime_s: Math.round(process.uptime()) }, "BI heartbeat");
}, 60_000);
heartbeat.unref();

function shutdown(signal: string) {
  logger.info({ signal }, "BI shutdown initiated");
  clearInterval(heartbeat);
  server.close(() => {
    logger.info("BI HTTP listener closed");
    pool.end()
      .then(() => logger.info("BI pg pool drained"))
      .catch((err) => logger.error({ err }, "BI pg pool drain error"))
      .finally(() => process.exit(0));
  });
  setTimeout(() => {
    logger.warn("BI shutdown hard-exit after 10s");
    process.exit(1);
  }, 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT",  () => shutdown("SIGINT"));

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "BI unhandledRejection");
});
// BI_SERVER_v784_PROCESS_EXIT - state after an uncaught exception is undefined;
// log it and exit so the host restarts a clean process.
process.on("uncaughtException", (err) => {
  logger.error({ err }, "BI uncaughtException");
  process.exit(1);
});
