// BI_SERVER_CRM_MARKETING_REASON_v1 - the contacts list says why a contact is "No" for marketing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { pool } from "../../db";
import { requireAuth } from "../../platform/auth";
import biCrmRoutes from "../biCrmRoutes";

const tag = "mr" + randomUUID().slice(0, 8);
const auth = () => `Bearer ${jwt.sign({ staffUserId: "staff-mr", role: "admin" }, process.env.JWT_SECRET as string)}`;

describe.skipIf(!process.env.DATABASE_URL)("BI marketing reason (real DB)", () => {
  beforeAll(async () => {
    const add = (k: string, excluded: boolean) => pool.query(`INSERT INTO bi_contacts (full_name, email, outreach_excluded) VALUES ($1, $2, $3)`, [`${k} ${tag}`, `${k}.${tag}@example.com`, excluded]);
    await add("yes", false); await add("bounce", false); await add("unsub", false); await add("removed", true);
    await pool.query(`INSERT INTO bi_suppressions (email, channel, reason) VALUES ($1, 'email', 'bounce'), ($2, 'email', 'unsubscribe')`, [`bounce.${tag}@example.com`, `unsub.${tag}@example.com`]);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM bi_suppressions WHERE email LIKE $1`, [`%.${tag}@example.com`]);
    await pool.query(`DELETE FROM bi_contacts WHERE full_name LIKE $1`, [`% ${tag}`]);
  });

  it("labels each No", async () => {
    const a = express(); a.use(express.json()); a.use("/api/v1/bi", requireAuth, biCrmRoutes);
    const r = await request(a).get(`/api/v1/bi/crm/contacts?q=${tag}&pageSize=50`).set("Authorization", auth());
    expect(r.status).toBe(200);
    const by = Object.fromEntries((r.body.data as any[]).map((c) => [String(c.full_name).split(" ")[0], c.marketing_block]));
    expect(by).toEqual({ yes: null, bounce: "bounced", unsub: "unsubscribed", removed: "removed_from_outreach" });
  });
});
