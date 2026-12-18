// Opt-in producer verification. Read only the pinned Git objects. Keep the real
// BF router, JWT verifier, SQL claim/ack and publisher trigger. Supply a dedicated
// test connection and reject unrelated staff routes without starting BF workers.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import type { PoolClient } from "pg";
import express from "express";
import request from "supertest";
import ts from "typescript";
import { expect } from "vitest";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";

const revision = "f90a1adddb60e20f73e0fa9ce75c2bc31fef282b";
const source = (path: string) =>
  execFileSync("git", ["-C", process.env.BF_CONTRACT_REPO!, "show", revision + ":" + path], { encoding: "utf8" });

export async function withBf(
  db: PoolClient,
  secret: string,
  run: (send: typeof fetch, producer: { enqueue: Function; consumePgiBooking: Function }) => Promise<void>,
) {
  const dir = mkdtempSync(join(process.cwd(), ".bf-contract-"));
  const schema = "bf_" + randomUUID().replaceAll("-", "");
  try {
    const save = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    for (const file of [
      "routes/pgi",
      "pgi/events",
      "pgi/bookings",
      "services/bookings/parseBooking",
      "pgi/mailPolicy",
      "auth/serviceTokens",
      "middleware/safeHandler",
    ]) {
      save(
        file + ".js",
        ts.transpileModule(source("src/" + file + ".ts"), {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.CommonJS,
            esModuleInterop: true,
          },
        }).outputText,
      );
    }
    save("db.js", "exports.pool = {};");
    save("middleware/auth.js", "exports.requireAuth = (_,res)=>res.sendStatus(403);");
    save("middleware/silo.js", "exports.resolveSiloFromRequest = ()=>null;");
    save("auth/principal.js", "exports.principalFromRequest = ()=>null;");
    const load = createRequire(join(dir, "test.cjs"));
    load("./db.js").pool = db;
    const app = express();
    app.use(express.json());
    app.use("/api/pgi/v1", load("./routes/pgi.js").default);

    await db.query("CREATE SCHEMA " + schema + "; SET search_path TO " + schema + ",pg_catalog");
    await db.query(`CREATE TABLE users(id uuid PRIMARY KEY);
    CREATE TABLE linkedin_ads_connection(id uuid);
    CREATE TABLE client_bookings(id uuid PRIMARY KEY,client_email text,client_name text,client_phone text,starts_at timestamptz,
      duration_min integer,kind text,staff_user_id uuid,status text,graph_event_id text)`);
    await db.query(source("migrations/2027_01_24_pgi_shared.sql"));
    const claim = "/api/pgi/v1/events/claim";
    const base = { kind: "service", iss: "bi-server", aud: "bf-server", scope: "pgi:events", silo: "BI" };
    for (const change of [
      { scope: "bi:service" },
      { silo: "BF" },
      { iss: "agent" },
      { aud: "bi-server" },
      { kind: "staff" },
    ]) {
      await request(app)
        .post(claim)
        .set("Authorization", "Bearer " + jwt.sign({ ...base, ...change }, secret, { expiresIn: 60 }))
        .expect(403);
    }
    await request(app)
      .post(claim)
      .set("X-Silo", "BF")
      .set("Authorization", "Bearer " + jwt.sign(base, secret, { expiresIn: 60 }))
      .expect(403);
    await request(app).post(claim).expect(403);
    await run(
      async (input, init) => {
        const url = new URL(String(input));
        expect(url.origin).toBe("https://bf.test");
        expect(init?.method).toBe("POST");
        const req = request(app)
          .post(url.pathname)
          .set(init?.headers as Record<string, string>);
        const res = await (init?.body ? req.send(String(init.body)) : req);
        return new Response(res.status === 204 ? null : res.text, { status: res.status });
      },
      { enqueue: load("./pgi/events.js").enqueue, consumePgiBooking: load("./pgi/bookings.js").consumePgiBooking },
    );
  } finally {
    await db.query("RESET search_path; DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    rmSync(dir, { recursive: true, force: true });
  }
}
