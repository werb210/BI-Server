// BI_SERVER_UNIPILE_v1 - every 5 minutes: the LinkedIn steps due for Todd and Andrew, done through Unipile.
import { pool as defaultPool } from "../db";
import { logger } from "../platform/logger";
import { autopilotTick } from "../services/linkedin/autopilot";
import { createTask } from "./marketingWorker";

let timer: NodeJS.Timeout | null = null;
let running = false;
export function startLinkedInAutopilot(db: any = defaultPool): void {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    autopilotTick(db, new Date(), createTask).catch((err) => logger.warn({ err: (err as Error)?.message }, "linkedin.autopilot.tick_failed")).finally(() => { running = false; });
  }, 5 * 60_000);
  timer.unref();
}
