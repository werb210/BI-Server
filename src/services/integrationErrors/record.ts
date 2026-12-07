// BI_SERVER_INTEGRATION_ERRORS_v1 - record an outside-service failure. Never throws.
import { logger } from "../../platform/logger";
export type IntegrationService = "sendgrid" | "twilio" | "microsoft" | "signnow";
export async function recordIntegrationError(e: { service: IntegrationService; kind: string; message: string; target?: string | null; context?: Record<string, unknown> }): Promise<void> {
  if (process.env.NODE_ENV === "test" && process.env.INTEGRATION_ERRORS_IN_TESTS !== "1") return;
  try {
    const { pool } = await import("../../db");
    await pool.query(
      `INSERT INTO bi_integration_errors (service, kind, message, target, context) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [e.service, e.kind.slice(0, 80), String(e.message || "").slice(0, 1000), e.target ? String(e.target).slice(0, 300) : null, JSON.stringify(e.context ?? {})],
    );
  } catch (err) {
    logger.warn({ err, service: e.service, kind: e.kind }, "bi.integration_errors.record_failed");
  }
}
