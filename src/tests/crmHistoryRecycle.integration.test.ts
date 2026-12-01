// BI_SERVER_CRM_HISTORY_RECYCLE_v1 / BI_SERVER_IMPORT_SMART_MATCH_v1 - field history, Recently deleted and smarter
// import matching, on the real schema. Skips itself without a database (the unit job).
import { afterAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const tag = "hr" + Math.floor(Math.random() * 1e9);

describe.skipIf(!HAS_DB)("BI CRM history, recycle bin and import matching", () => {
  const token = () => jwt.sign({ staffUserId: "staff-77", role: "admin", capabilities: ["marketing:outreach"] }, process.env.JWT_SECRET as string);
  async function app() {
    const { requireAuth } = await import("../platform/auth");
    const { default: history } = await import("../routes/biCrmHistoryRoutes");
    const { default: crm } = await import("../routes/biCrmRoutes");
    const { default: imports } = await import("../routes/biListImportRoutes");
    const a = express(); a.use(express.json());
    a.use("/api/v1/bi", requireAuth, history, crm, imports);
    return a;
  }
  const auth = { Authorization: `Bearer ${token()}` };

  afterAll(async () => {
    const { pool } = await import("../db");
    await pool.query(`DELETE FROM bi_contacts WHERE full_name LIKE $1`, [`%${tag}%`]).catch((e) => console.warn("cleanup", String(e)));
    await pool.query(`DELETE FROM bi_companies WHERE legal_name LIKE $1`, [`%${tag}%`]).catch((e) => console.warn("cleanup", String(e)));
  });

  it("records who changed a field and restores a deleted contact", async () => {
    const { pool } = await import("../db");
    const a = await app();
    const c = await pool.query(`INSERT INTO bi_contacts (full_name, email) VALUES ($1, $2) RETURNING id`, [`Jane ${tag}`, `jane-${tag}@x.test`]);
    const id = c.rows[0].id;
    expect((await request(a).patch(`/api/v1/bi/crm/contacts/${id}`).set(auth).send({ title: "CFO" })).status).toBe(200);
    const h = await request(a).get(`/api/v1/bi/crm/contacts/${id}/history`).set(auth);
    expect(h.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ field: "title", label: "Job title", new_value: "CFO", changed_by: "staff-77", source_label: "Portal" })]));
    expect((await request(a).delete(`/api/v1/bi/crm/contacts/${id}`).set(auth)).status).toBe(200);
    const bin = await request(a).get(`/api/v1/bi/crm/recycle-bin`).set(auth);
    const rec = bin.body.data.find((r: any) => r.record_id === id);
    expect(rec).toMatchObject({ entity: "contact", label: `Jane ${tag}`, deleted_by: "staff-77", days_left: 30 });
    expect((await request(a).post(`/api/v1/bi/crm/recycle-bin/${rec.id}/restore`).set(auth)).body).toMatchObject({ ok: true, result: "restored", entity: "contact", record_id: id });
    expect((await pool.query(`SELECT title FROM bi_contacts WHERE id = $1`, [id])).rows[0].title).toBe("CFO");
  });

  it("matches O'Donnell to O’Donnell at Acme Inc. / ACME and keeps the name and email on file", async () => {
    const { pool } = await import("../db");
    const co = await pool.query(`INSERT INTO bi_companies (legal_name) VALUES ($1) RETURNING id`, [`Acme ${tag} Inc.`]);
    const ct = await pool.query(`INSERT INTO bi_contacts (full_name, email, company_id) VALUES ($1, $2, $3) RETURNING id`, [`Hugh O’Donnell ${tag}`, `hugh-${tag}@acme.test`, co.rows[0].id]);
    const r = await request(await app()).post(`/api/v1/bi/crm/list-import`).set(auth).send({
      companies: [{ name: `ACME ${tag}` }],
      contacts: [{ name: `Hugh O'Donnell ${tag}`, email: `hodonnell-${tag}@gmail.test`, company_name: `ACME ${tag}`, job_title: "Owner" }],
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ companies_updated: 1, companies_created: 0, contacts_updated: 1, contacts_created: 0, contacts_matched_loosely: 1 });
    const row = (await pool.query(`SELECT full_name, email, title FROM bi_contacts WHERE id = $1`, [ct.rows[0].id])).rows[0];
    expect(row).toMatchObject({ full_name: `Hugh O’Donnell ${tag}`, email: `hugh-${tag}@acme.test`, title: "Owner" });
  });
});

describe.skipIf(!HAS_DB)("BI_SERVER_CRM_LIST_SPEED_v1 contact list paging", () => {
  it("returns the page in sort order with the marketing columns and the total", async () => {
    const { pool } = await import("../db");
    const { requireAuth } = await import("../platform/auth");
    const { default: crm } = await import("../routes/biCrmRoutes");
    const a = express(); a.use(express.json()); a.use("/api/v1/bi", requireAuth, crm);
    const tok = jwt.sign({ staffUserId: "staff-77", role: "admin" }, process.env.JWT_SECRET as string);
    for (const n of ["Alpha", "Bravo", "Charlie"]) await pool.query(`INSERT INTO bi_contacts (full_name, email, tags) VALUES ($1, $2, ARRAY[$3])`, [`${n} ${tag}`, `${n.toLowerCase()}-${tag}@x.test`, `pagetest${tag}`]);
    await pool.query(`INSERT INTO bi_suppressions (identifier, email, channel, reason) VALUES ($1, $1, 'email', 'unsubscribe')`, [`bravo-${tag}@x.test`]);
    const r = await request(a).get(`/api/v1/bi/crm/contacts?tags=pagetest${tag}&sort=full_name:asc&page=1&pageSize=2`).set("Authorization", `Bearer ${tok}`);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(3);
    const mine = r.body.data.filter((c: any) => String(c.full_name).endsWith(tag));
    expect(mine.map((c: any) => c.full_name)).toEqual([`Alpha ${tag}`, `Bravo ${tag}`]);
    expect(mine[1]).toMatchObject({ marketing_contact: false, marketing_block: "unsubscribed" });
    const p2 = await request(a).get(`/api/v1/bi/crm/contacts?tags=pagetest${tag}&sort=full_name:asc&page=2&pageSize=2`).set("Authorization", `Bearer ${tok}`);
    expect(p2.body.data.some((c: any) => c.full_name === `Charlie ${tag}`)).toBe(true);
    await pool.query(`DELETE FROM bi_suppressions WHERE email = $1`, [`bravo-${tag}@x.test`]);
  });
});

describe.skipIf(!HAS_DB)("BI_SERVER_LINKS_FILTER_v1", () => {
  it("finds contacts with no company and companies with no people", async () => {
    const { pool } = await import("../db");
    const { requireAuth } = await import("../platform/auth");
    const { default: crm } = await import("../routes/biCrmRoutes");
    const a = express(); a.use(express.json()); a.use("/api/v1/bi", requireAuth, crm);
    const tok = jwt.sign({ staffUserId: "staff-77", role: "admin" }, process.env.JWT_SECRET as string);
    const co = await pool.query(`INSERT INTO bi_companies (legal_name, tags) VALUES ($1, ARRAY[$2]) RETURNING id`, [`Lonely Co ${tag}`, `linktest${tag}`]);
    await pool.query(`INSERT INTO bi_contacts (full_name, tags) VALUES ($1, ARRAY[$2])`, [`Solo ${tag}`, `linktest${tag}`]);
    const c = await request(a).get(`/api/v1/bi/crm/contacts?tags=linktest${tag}&links=no_company`).set("Authorization", `Bearer ${tok}`);
    expect(c.body.data.map((x: any) => x.full_name)).toContain(`Solo ${tag}`);
    const k = await request(a).get(`/api/v1/bi/crm/companies?tags=linktest${tag}&links=no_people`).set("Authorization", `Bearer ${tok}`);
    expect(k.body.data.map((x: any) => x.id)).toContain(co.rows[0].id);
    const act = await request(a).get(`/api/v1/bi/crm/contacts?tags=linktest${tag}&links=no_activity`).set("Authorization", `Bearer ${tok}`);
    expect(act.status).toBe(200);
    const deals = await request(a).get(`/api/v1/bi/crm/companies?tags=linktest${tag}&links=no_deals`).set("Authorization", `Bearer ${tok}`);
    expect(deals.status).toBe(200);
  });
});
