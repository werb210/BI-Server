// BI_SERVER_ACTIVITY_PREVIEWS_v1 (Todd 2026-12-01, HubSpot parity) - the BI copy of BF-Server's timeline previews:
// a one-sentence summary under each long email, note, call or message on a BI contact's timeline. Made on demand for
// the items on screen, kept in bi_activity_previews, and made again only when the item's text changes. Short text
// needs no AI: it is its own preview.
import crypto from "node:crypto";
import OpenAI from "openai";
import { env } from "../../platform/env";
import { logger } from "../../platform/logger";

type Q = { query: (sql: string, params: unknown[]) => Promise<{ rows: any[] }> };
export type Summarize = (kind: string, text: string) => Promise<string | null>;

const SHORT = 160;
const MAX_INPUT = 6000;
const MAX_NEW_PER_CALL = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 32);

export function cleanText(raw: string): string {
  return String(raw ?? "")
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    // Drop the quoted earlier message in a reply.
    .split(/\n\s*(?:On .{5,120} wrote:|-{2,}\s*Original Message|From: .+@)/i)[0]!
    .replace(/\s+/g, " ")
    .trim();
}

let client: OpenAI | null | undefined;
export const defaultSummarize: Summarize = async (kind, text) => {
  if (client === undefined) client = env.OPENAI_API_KEY ? new OpenAI({ apiKey: env.OPENAI_API_KEY }) : null;
  if (!client) return null;
  const r = await client.chat.completions.create({
    model: process.env.ACTIVITY_PREVIEW_MODEL || "gpt-4o-mini",
    temperature: 0.2,
    messages: [
      { role: "system", content: "You write one-line previews for a CRM timeline used by a team that sells personal guarantee insurance to business owners through lenders. One plain sentence, at most 22 words, saying what happened or what was asked or agreed. No greeting, no staff names, no quotation marks, no markdown." },
      { role: "user", content: `Summarise this ${kind.replace(/_/g, " ")} in one line:\n\n${text.slice(0, MAX_INPUT)}` },
    ],
  });
  const line = String(r.choices?.[0]?.message?.content ?? "").replace(/\s+/g, " ").replace(/^["'“]|["'”]$/g, "").trim();
  return line ? line.slice(0, 220) : null;
};

/** Previews for the requested bi_contact_activity ids: kept ones at once, short text as is, up to 25 new ones made now. */
export async function getActivityPreviews(db: Q, rawIds: unknown[], summarize: Summarize = defaultSummarize): Promise<Record<string, string>> {
  const ids = [...new Set(rawIds.map((x) => String(x ?? "")).filter((x) => UUID.test(x)))].slice(0, 200);
  if (!ids.length) return {};
  const src = await db.query(
    `SELECT a.id::text AS id, a.event_type, COALESCE(NULLIF(a.meta->>'subject', '') || E'\\n', '') || COALESCE(a.body, '') AS t,
            p.summary, p.source_hash
       FROM bi_contact_activity a LEFT JOIN bi_activity_previews p ON p.activity_id = a.id
      WHERE a.id = ANY($1::uuid[])`,
    [ids],
  );
  const out: Record<string, string> = {};
  let made = 0;
  for (const r of src.rows) {
    const text = cleanText(r.t);
    if (!text) continue;
    if (text.length <= SHORT) { out[r.id] = text; continue; }
    const h = sha(text);
    if (r.summary && r.source_hash === h) { out[r.id] = String(r.summary); continue; }
    if (made >= MAX_NEW_PER_CALL) continue;
    made++;
    try {
      const line = await summarize(String(r.event_type ?? "activity").toLowerCase(), text);
      if (!line) continue;
      out[r.id] = line;
      await db.query(
        `INSERT INTO bi_activity_previews (activity_id, summary, source_hash, created_at) VALUES ($1::uuid, $2, $3, now())
         ON CONFLICT (activity_id) DO UPDATE SET summary = EXCLUDED.summary, source_hash = EXCLUDED.source_hash, created_at = now()`,
        [r.id, line, h],
      );
    } catch (err) {
      logger.warn({ err, id: r.id }, "bi_activity_preview_failed");
    }
  }
  return out;
}
