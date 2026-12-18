import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import { z } from "zod";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { BI_ISSUER, BF_AUDIENCE } from "../platform/serviceTokens";
import { bfEvent, ingest } from "../services/acquisition/bfEvents";
import { workersEnabled } from "./workersSwitch";

function enabled() {
  return workersEnabled() && process.env.PGI_BF_CONSUMER_ENABLED === "true" && process.env.PGI_PAUSED !== "true";
}

function credential() {
  const secret = process.env.PGI_EVENTS_JWT_SECRET?.trim();
  if (
    !secret ||
    secret.length < 32 ||
    [
      "JWT_SECRET",
      "BI_SERVICE_JWT_SECRET",
      "AGENT_SERVICE_JWT_SECRET",
      "BACKEND_SERVICE_TOKEN",
      "PGI_WEBSITE_SECRET",
    ].some((k) => process.env[k]?.trim() === secret)
  )
    throw Error("invalid_events_secret");
  return jwt.sign({ kind: "service", silo: "BI", scope: "pgi:events" }, secret, {
    issuer: BI_ISSUER,
    audience: BF_AUDIENCE,
    algorithm: "HS256",
    expiresIn: 60,
  });
}

async function post(send: typeof fetch, path: string, lease?: string) {
  const url = new URL("/api/pgi/v1/events/" + path, process.env.BF_SERVER_URL);
  if (url.protocol !== "https:" || url.username || url.password) throw Error("invalid_bf_origin");
  return send(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: "Bearer " + credential(),
      "X-Silo": "BI",
      ...(lease ? { "Content-Type": "application/json" } : {}),
    },
    body: lease ? JSON.stringify({ lease }) : undefined,
  });
}

export async function pullBfEvents(db: Pool, send: typeof fetch = fetch) {
  const stats = { claimed: 0, acknowledged: 0, deferred: 0 };
  if (!enabled()) return stats;
  const res = await post(send, "claim");
  if (res.status !== 200) throw Error("bf_claim_failed");
  const { events } = z.strictObject({ events: z.array(z.unknown()).max(25) }).parse(await res.json());
  stats.claimed = events.length;
  for (const raw of events) {
    if (!enabled()) break;
    try {
      const { lease, lease_until, ...event } = bfEvent.parse(raw);
      if (Date.parse(lease_until) <= Date.now()) continue;
      await ingest(db, event);
      // BF owns exponential retry and dead-letter review. Lost ACKs get a
      // fresh lease on redelivery, with no repetition of local effects.
      if (Date.parse(lease_until) > Date.now() && (await post(send, event.id + "/ack", lease)).status === 204)
        stats.acknowledged++;
    } catch {
      // No payload, token or provider exception in logs. Isolate poison items.
    }
  }
  stats.deferred = stats.claimed - stats.acknowledged;
  return stats;
}

export function startBfPgiEvents() {
  if (!enabled()) return;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const stats = await pullBfEvents(pool);
      if (stats.deferred) logger.warn(stats, "pgi.bf.deferred");
    } catch {
      logger.error("pgi.bf.claim_failed");
    } finally {
      busy = false;
    }
  }, 30000).unref();
}
