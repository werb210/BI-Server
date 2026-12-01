// BI_SERVER_EMAIL_CONTACTS_v1 - contacts from staff sent mail and details from signatures, on the real schema.
// Skips itself without a database (the unit job).
import { afterAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const tag = "ec" + Math.floor(Math.random() * 1e9);

describe.skipIf(!HAS_DB)("BI contacts from email", () => {
  const service = () => jwt.sign({ kind: "service", source: "bf-server" }, process.env.JWT_SECRET as string);
  async function app() {
    const { default: internal } = await import("../routes/biInternalServiceRoutes");
    const a = express(); a.use(express.json()); a.use("/api/v1/bi/internal", internal);
    return a;
  }
  afterAll(async () => {
    const { pool } = await import("../db");
    await pool.query(`DELETE FROM bi_contacts WHERE email LIKE $1`, [`%${tag}%`]).catch((e) => console.warn("cleanup", String(e)));
  });

  it("creates a work-address recipient, skips personal mail, and logs the email once", async () => {
    const { pool } = await import("../db");
    const a = await app();
    const body = {
      mode: "work", subject: "PGI for your borrowers", body: "<p>Hi Sam, here is the one-pager.</p><p>On Mon Bob wrote:</p><p>old</p>",
      at: "2027-01-05T15:00:00Z", message_id: `msg-${tag}`, staff_user_id: "andrew-1", staff_name: "Andrew",
      recipients: [{ address: `Sam.Lee@${tag}.test`, name: "Sam Lee" }, { address: `${tag}@gmail.com`, name: "Personal" }, { address: "x@boreal.financial" }],
    };
    const r = await request(a).post("/api/v1/bi/internal/email/sent").set("Authorization", `Bearer ${service()}`).send(body);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, created: 1, logged: 1 });
    const c = await pool.query(`SELECT id, full_name, first_name, last_name, tags, source_first FROM bi_contacts WHERE email = $1`, [`sam.lee@${tag}.test`]);
    expect(c.rows[0]).toMatchObject({ full_name: "Sam Lee", first_name: "Sam", last_name: "Lee", source_first: "email" });
    expect(c.rows[0].tags).toContain("email");
    const act = await pool.query(`SELECT body, meta FROM bi_contact_activity WHERE contact_id = $1`, [c.rows[0].id]);
    expect(act.rows).toHaveLength(1);
    expect(act.rows[0].meta).toMatchObject({ subject: "PGI for your borrowers", direction: "outbound" });
    expect(act.rows[0].body).toContain("one-pager");
    expect(act.rows[0].body).not.toContain("old");
    const again = await request(a).post("/api/v1/bi/internal/email/sent").set("Authorization", `Bearer ${service()}`).send(body);
    expect(again.body).toMatchObject({ created: 0, logged: 0 });
    expect((await pool.query(`SELECT 1 FROM bi_contacts WHERE email = $1`, [`${tag}@gmail.com`])).rowCount).toBe(0);
  });

  it("fills blank fields from a signature and never overwrites", async () => {
    const { pool } = await import("../db");
    const a = await app();
    const c = await pool.query(`INSERT INTO bi_contacts (full_name, email, title) VALUES ('Dana Fox', $1, NULL) RETURNING id`, [`dana@${tag}.test`]);
    const sig = "Thanks, sounds good.\n\nDana Fox\nVP Commercial Lending\nNorthbank Capital\nOffice: (403) 555-0101\nMobile: 403-555-0199";
    const r = await request(a).post("/api/v1/bi/internal/email/signature").set("Authorization", `Bearer ${service()}`)
      .send({ address: `dana@${tag}.test`, name: "Dana Fox", body: sig });
    expect(r.body).toMatchObject({ ok: true, changed: 1 });
    const row = (await pool.query(`SELECT title, organization_name, phone_e164, secondary_phone FROM bi_contacts WHERE id = $1`, [c.rows[0].id])).rows[0];
    expect(row).toMatchObject({ title: "VP Commercial Lending", organization_name: "Northbank Capital", phone_e164: "+14035550101", secondary_phone: "+14035550199" });
    await pool.query(`UPDATE bi_contacts SET title = 'Typed by staff' WHERE id = $1`, [c.rows[0].id]);
    await request(a).post("/api/v1/bi/internal/email/signature").set("Authorization", `Bearer ${service()}`)
      .send({ address: `dana@${tag}.test`, name: "Dana Fox", body: sig.replace("VP Commercial Lending", "CEO") });
    expect((await pool.query(`SELECT title FROM bi_contacts WHERE id = $1`, [c.rows[0].id])).rows[0].title).toBe("Typed by staff");
    const h = await pool.query(`SELECT source FROM bi_crm_field_history WHERE record_id = $1 AND field = 'title'`, [c.rows[0].id]).catch(() => ({ rows: [] as any[] }));
    if (h.rows.length) expect(h.rows.map((x: any) => x.source)).toContain("email");
  });
});
