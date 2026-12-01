// BI_SERVER_ACTIVITY_PREVIEWS_v1 - one-line timeline previews on the real schema. Skips itself without a database.
import { afterAll, describe, expect, it, vi } from "vitest";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const tag = "ap" + Math.floor(Math.random() * 1e9);

describe.skipIf(!HAS_DB)("BI timeline previews", () => {
  afterAll(async () => {
    const { pool } = await import("../db");
    await pool.query(`DELETE FROM bi_contacts WHERE full_name LIKE $1`, [`%${tag}%`]).catch((e) => console.warn("cleanup", String(e)));
  });

  it("returns short text as is, summarises long text once, and remakes it when the text changes", async () => {
    const { pool } = await import("../db");
    const { getActivityPreviews } = await import("../services/crm/activityPreviews");
    const c = await pool.query(`INSERT INTO bi_contacts (full_name) VALUES ($1) RETURNING id`, [`Pat ${tag}`]);
    const long = "We talked about the PGI quote for the new equipment loan. ".repeat(6);
    const rows = await pool.query(
      `INSERT INTO bi_contact_activity (contact_id, event_type, body, meta, occurred_at, created_at)
       VALUES ($1, 'note', 'Left a voicemail.', '{}'::jsonb, now(), now()),
              ($1, 'email', $2, '{"subject":"Quote"}'::jsonb, now(), now())
       RETURNING id::text`,
      [c.rows[0].id, `<p>${long}</p><p>On Mon, Jan 5, 2027 Bob wrote:</p><p>old stuff</p>`],
    );
    const [shortId, longId] = rows.rows.map((r: any) => r.id);
    const summarize = vi.fn(async () => "Discussed the PGI quote for an equipment loan.");
    const first = await getActivityPreviews(pool, [shortId, longId, "not-an-id"], summarize);
    expect(first).toEqual({ [shortId]: "Left a voicemail.", [longId]: "Discussed the PGI quote for an equipment loan." });
    expect(summarize).toHaveBeenCalledTimes(1);
    expect((summarize.mock.calls[0] as any)[1]).not.toContain("old stuff");

    await getActivityPreviews(pool, [longId], summarize);
    expect(summarize).toHaveBeenCalledTimes(1); // kept

    await pool.query(`UPDATE bi_contact_activity SET body = $2 WHERE id = $1`, [longId, long + " Also the renewal date."]);
    await getActivityPreviews(pool, [longId], summarize);
    expect(summarize).toHaveBeenCalledTimes(2); // text changed
  });
});
