// BI_SERVER_BLOCK_v212_SUBMIT_GUARDS_v1
import type { Request, Response, NextFunction } from "express";
import { setCorsHeadersIfAllowed } from "../platform/corsOrigins";
import { logger } from "../platform/logger";

const API_TIMEOUT_MS = 10000;
// BI_SERVER_LONG_ROUTES_v1 - bulk list imports and exports write or read thousands of rows; 10 s cut them off with a
// 503 while the work finished anyway (and the handler then failed with "headers already sent").
const LONG_ROUTES: Array<[RegExp, number]> = [
  [/^\/api\/v1\/bi\/crm\/list-import/, 180000],
  [/^\/api\/v1\/bi\/crm\/directory-export/, 60000],
  [/^\/api\/v1\/bi\/unipile\/videos/, 180000], // BI_SERVER_UNIPILE_v1 - a video upload (up to 20 MB) takes longer than 10 s
];
export function timeoutFor(path: string): number {
  for (const [re, ms] of LONG_ROUTES) if (re.test(path)) return ms;
  return API_TIMEOUT_MS;
}

// BI_SERVER_LATE_RESPONSE_v1 - once the 503 has gone out, the handler's own answer (or its catch block's 500) arrives
// later and threw "Cannot set headers after they are sent", logged twice as an unhandled error. After a timeout the
// response methods become no-ops and the late answer is logged once, as a warning, with how long the work took.
export function muteLateResponse(req: Request, res: Response, startedAt: number): void {
  let logged = false;
  const late = () => {
    if (!logged) {
      logged = true;
      logger.warn({ requestId: req.id, method: req.method, path: req.path, ms: Date.now() - startedAt }, "late_response_after_timeout");
    }
    return res;
  };
  const r = res as any;
  r.status = late;
  r.set = late;
  r.header = late;
  r.setHeader = late;
  r.json = late;
  r.send = late;
  r.sendStatus = late;
  r.end = late;
}

export function apiTimeoutGuard(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith("/api/")) return next();

  const ms = timeoutFor(req.path);
  const startedAt = Date.now();
  const timer = setTimeout(() => {
    if (res.headersSent) return;
    // BI_SERVER_v789_CORS - only an allowed Origin is echoed back.
    setCorsHeadersIfAllowed(req.header("origin"), res);
    res.status(503).json({
      error: "server_timeout",
      message: `Request exceeded ${ms}ms server timeout`,
      requestId: req.id,
    });
    muteLateResponse(req, res, startedAt);
  }, ms);

  const clear = () => clearTimeout(timer);
  res.on("finish", clear);
  res.on("close", clear);
  next();
}
