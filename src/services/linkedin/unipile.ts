// BI_SERVER_UNIPILE_v1 (Todd 2026-12-20) - the Unipile v2 API (https://api.unipile.com/v2), which does the LinkedIn
// steps from Todd's and Andrew's own LinkedIn accounts. Off until UNIPILE_API_KEY is set in BI-Server's Azure settings.
import crypto from "node:crypto";

export const UNIPILE_BASE = (process.env.UNIPILE_BASE_URL || "https://api.unipile.com/v2").replace(/\/+$/, "");
export const unipileConfigured = () => Boolean((process.env.UNIPILE_API_KEY || "").trim());

export class UnipileError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = "UnipileError"; }
}

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...a) => fetch(...a);
/** Tests swap the network out. */
export function setUnipileFetch(f: Fetch | null) { fetchImpl = f ?? ((...a) => fetch(...a)); }

async function call<T = any>(method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>): Promise<T> {
  const key = (process.env.UNIPILE_API_KEY || "").trim();
  if (!key) throw new UnipileError(0, "Unipile is not connected (UNIPILE_API_KEY is not set).");
  const qs = query ? Object.entries(query).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&") : "";
  // BI_SERVER_UNIPILE_RATE_LIMIT_v1 (2026-12-20) - Unipile allows about 10 requests at a time and answers 429
  // "Retry in N seconds" past that. A 429 was not carried out, so waiting and sending again is safe.
  let r!: Response; let text = ""; let j: any = null;
  for (let attempt = 0; ; attempt++) {
    r = await fetchImpl(`${UNIPILE_BASE}${path}${qs ? `?${qs}` : ""}`, {
      method,
      headers: { "X-API-KEY": key, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    text = await r.text();
    j = null;
    try { j = text ? JSON.parse(text) : null; } catch { j = { raw: text.slice(0, 500) }; }
    if (r.status !== 429 || attempt >= 6) break;
    const said = Number(String(j?.detail ?? j?.message ?? "").match(/(\d+)\s*second/i)?.[1] ?? r.headers?.get?.("retry-after") ?? NaN);
    const waitMs = Math.min(60_000, (Number.isFinite(said) && said > 0 ? said : 3 * (attempt + 1)) * 1000 + 500);
    await new Promise((res) => setTimeout(res, waitMs));
  }
  if (!r.ok) throw new UnipileError(r.status, String(j?.detail ?? j?.message ?? j?.title ?? j?.error ?? `Unipile ${r.status}`).slice(0, 300));
  return j as T;
}

const acc = (id: string) => `/${encodeURIComponent(id)}`;

/** The public identifier in a LinkedIn profile link (/in/jane-doe-123 -> jane-doe-123). */
export function publicIdFromUrl(url: string | null | undefined): string | null {
  const m = String(url ?? "").match(/linkedin\.com\/in\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]).replace(/\/+$/, "") : null;
}

export type LiUser = { id: string; public_identifier?: string | null; display_name?: string | null; headline?: string | null; location?: string | null;
  profile_url?: string | null; work_experience?: Array<{ company?: { name?: string | null } | null; job_title?: string | null; ended_on?: unknown }> };

/** A profile by its provider id (ACo...) or public identifier. Opening it shows as a profile visit on LinkedIn. */
export async function getProfile(accountId: string, identifier: string): Promise<LiUser> {
  const j = await call<any>("GET", `${acc(accountId)}/users/${encodeURIComponent(identifier)}`);
  return (j?.data ?? j) as LiUser;
}

/** A connection invitation, with an optional note (LinkedIn allows 300 characters). */
export async function sendInvitation(accountId: string, userId: string, note?: string | null): Promise<any> {
  return call("POST", `${acc(accountId)}/users/me/relation-requests`, { user_id: userId, ...(note ? { message: note.slice(0, 300) } : {}) });
}

export type Attachment = { content: string; content_type: string; filename: string; send_mode?: "native" | "file" };
/** A message to a person (opens or reuses the chat). inmail: true sends it as InMail to someone not connected. */
export async function sendMessage(accountId: string, userId: string, text: string, opts: { inmail?: boolean; attachments?: Attachment[] } = {}): Promise<{ chat_id?: string; message_id?: string }> {
  const j = await call<any>("POST", `${acc(accountId)}/inboxes/CLASSIC_PRIMARY/chats/send`, {
    users_ids: userId,
    text,
    ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
    ...(opts.inmail ? { specifics: { linkedin: { classic: { inmail: true } } } } : {}),
  });
  const d = j?.data ?? j ?? {};
  return { chat_id: d.chat_id ?? d.id ?? undefined, message_id: d.message_id ?? undefined };
}

/** People from a Sales Navigator people-search link, a page at a time. */
export async function salesNavigatorSearch(accountId: string, url: string, offset = 0, limit = 50): Promise<{ items: LiUser[]; total: number | null; next: string | null }> {
  const j = await call<any>("POST", `${acc(accountId)}/linkedin/sales-navigator/search`, { url }, { offset, limit });
  const items = Array.isArray(j?.data) ? j.data : Array.isArray(j?.items) ? j.items : [];
  return { items, total: j?.total_count ?? j?.paging?.total_count ?? null, next: j?.next_cursor ?? null };
}

/** BI_SERVER_UNIPILE_LOOKUP_v1 - people matching keywords (e.g. "Jane Doe Acme Bank") through Sales Navigator search. */
export async function searchPeople(accountId: string, keywords: string, limit = 5): Promise<LiUser[]> {
  const j = await call<any>("POST", `${acc(accountId)}/linkedin/sales-navigator/search/people`, { keywords }, { limit });
  return Array.isArray(j?.data) ? j.data : Array.isArray(j?.items) ? j.items : [];
}

/** BI_SERVER_LI_CRM_SYNC_v1 - one page of the account owner's LinkedIn connections. */
export async function listRelations(accountId: string, cursor: string | null, limit = 100): Promise<{ items: any[]; cursor: string | null }> {
  const j = await call<any>("GET", `${acc(accountId)}/users/me/relations`, undefined, { limit, ...(cursor ? { cursor } : {}) });
  const items = Array.isArray(j?.data) ? j.data : Array.isArray(j?.items) ? j.items : [];
  return { items, cursor: j?.cursor ?? j?.next_cursor ?? j?.paging?.cursor ?? null };
}

/** Registers BI-Server's webhook receiver with Unipile; returns the signing secret to store in UNIPILE_WEBHOOK_SECRET. */
export async function createWebhook(url: string): Promise<{ id: string; secret: string }> {
  const j = await call<any>("POST", `/webhooks/endpoints/`, {
    url,
    trigger_events: ["message.new", "message.receipt.read", "relation.new"],
    description: "BI-Server LinkedIn sequences",
  });
  const d = j?.data ?? j;
  return { id: d.id, secret: d.secret };
}

/** Checks the "unipile-signature: t=...,v0=..." header (HMAC SHA-256 of "t.rawBody", within 5 minutes). */
export function verifySignature(rawBody: string, header: string | undefined, secret: string, now = Date.now()): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t), sig = String(parts.v0 ?? "");
  if (!Number.isFinite(t) || !/^[0-9a-f]+$/i.test(sig)) return false;
  if (Math.abs(now / 1000 - t) > 300) return false;
  const want = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const a = Buffer.from(want, "hex"), b = Buffer.from(sig, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
