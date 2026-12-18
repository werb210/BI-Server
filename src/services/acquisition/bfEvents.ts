import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { appendActivity, transaction } from "./events";
import { STAGE_SQL, STAGE_AT_SQL } from "../engagement/engagement";
import { list } from "./policy";

const timestamp = z.iso.datetime({ offset: true });
const field = z.string().max(1024).nullish();
const base = {
  id: z.uuid(),
  lease: z.uuid(),
  lease_until: timestamp,
  silo: z.literal("BI"),
  external_id: z.string().min(1).max(1024),
  revision: z.string().min(1).max(256),
  occurred_at: timestamp,
  received_at: timestamp,
  resolution: z.strictObject({ email: z.email() }).nullish(),
};
const change = z.enum(["created", "updated", "cancelled"]);
export const bfEvent = z.discriminatedUnion("source", [
  z.strictObject({
    ...base,
    source: z.literal("linkedin_mail"),
    account: z.string().regex(/^urn:li:person:[\w-]+$/),
    external_id: z.string().regex(/^[a-f0-9]{64}$/),
    kind: z.enum(["acceptance_notice", "message_notice"]),
    evidence: z.strictObject({ name: field, confidence: z.literal("name_only") }),
  }),
  z.strictObject({
    ...base,
    source: z.literal("linkedin_form"),
    account: z.string().regex(/^urn:li:sponsoredAccount:\d+$/),
    kind: z.literal("lead"),
    evidence: z.strictObject({
      form: z.string().min(1),
      email: field,
      name: field,
      company: field,
      campaign: field,
    }),
  }),
  z.strictObject({
    ...base,
    source: z.literal("microsoft_bookings"),
    account: z.email(),
    kind: change,
    evidence: z.strictObject({ email: field, start: timestamp.nullable(), end: timestamp.nullable() }),
  }),
  z.strictObject({
    ...base,
    source: z.literal("pgi_page"),
    account: z.literal("pgi"),
    external_id: z.uuid(),
    kind: change,
    evidence: z.strictObject({
      name: field,
      email: field,
      phone: field,
      meeting: z.enum(["teams", "phone"]),
      duration: z.int().positive(),
      start: timestamp,
      rep: field,
      company: field,
      campaign: field,
      previous: z.uuid().optional(),
    }),
  }),
]);
type WithoutLease<T> = T extends unknown ? Omit<T, "lease" | "lease_until"> : never;
type Event = WithoutLease<z.infer<typeof bfEvent>>;
const normalized = (s?: string | null) => s?.trim().toLowerCase();

async function apply(db: PoolClient, e: Event) {
  const hold = async (reason: string) => {
    await db.query("UPDATE bi_pgi_bf_events SET reason=$2 WHERE id=$1", [e.id, reason]);
    return "review";
  };
  if (Date.parse(e.occurred_at) > Date.now() + 60000) return hold("future_event");
  if (
    (e.source === "linkedin_mail" && !list("PGI_MAIL_ACCOUNTS_BI").includes(e.account)) ||
    (e.source === "linkedin_form" &&
      (e.account !== "urn:li:sponsoredAccount:" + process.env.PGI_AD_ACCOUNT_ID ||
        !list("PGI_FORM_IDS").includes(e.evidence.form))) ||
    (e.source === "microsoft_bookings" && e.account !== normalized(process.env.PGI_BOOKINGS_ORGANIZER))
  )
    return hold("account");
  const email = normalized(e.resolution?.email ?? ("email" in e.evidence ? e.evidence.email : null));
  if (!z.email().safeParse(email).success) return hold("missing_identity");
  const matches = await db.query(
    `SELECT c.id,c.company_id,c.outreach_excluded,c.outreach_status,c.email_status,
   c.tags,co.legal_name,co.operating_name,o.rep_id,r.code,reg.rep_id registered_rep,
   EXISTS(SELECT FROM bi_suppressions s WHERE s.contact_id=c.id OR lower(trim(s.email)) IN ($1,lower(trim(c.email)))
      OR lower(trim(s.identifier)) IN ($1,lower(trim(c.email))) OR s.phone_e164=c.phone_e164) suppressed
   FROM bi_contacts c LEFT JOIN bi_companies co ON co.id=c.company_id
   LEFT JOIN bi_pgi_owners o ON o.company_id=c.company_id LEFT JOIN bi_field_reps r ON r.id=o.rep_id
   LEFT JOIN bi_pgi_register reg ON reg.company_id=c.company_id
   WHERE $1 IN (lower(trim(c.email)),lower(trim(c.secondary_email))) LIMIT 2 FOR UPDATE OF c`,
    [email],
  );
  const c = matches.rows[0];
  if (matches.rowCount !== 1 || !c.company_id || !c.legal_name) return hold("identity");
  const booking = e.source === "pgi_page" || e.source === "microsoft_bookings";
  const cancellation = e.kind === "cancelled";
  if (booking) {
    const previous = e.source === "pgi_page" ? e.evidence.previous : undefined;
    const priorKey = e.kind === "updated" && e.source === "pgi_page" ? previous : e.external_id;
    // BF confirms the replacement before cancelling the original, but leases
    // the original cancellation first. Compare against its booking revision.
    const replacement = e.source === "pgi_page" && e.kind === "updated";
    const prior = (
      await db.query(
        `SELECT * FROM bi_pgi_bf_events
    WHERE source=$1 AND account=$2 AND external_id=$3 AND id<>$4 AND (NOT $5::boolean OR kind<>'cancelled')
    AND (state='applied' OR received_at < (SELECT received_at FROM bi_pgi_bf_events WHERE id=$4)) AND state<>'dismissed'
    ORDER BY occurred_at DESC,received_at DESC LIMIT 1`,
        [e.source, e.account, priorKey, e.id, replacement],
      )
    ).rows[0];
    if (
      e.kind === "created"
        ? !!prior || !!previous
        : !prior ||
          prior.state !== "applied" ||
          prior.contact_id !== c.id ||
          prior.company_id !== c.company_id ||
          (e.source === "microsoft_bookings" && prior.kind === "cancelled") ||
          +prior.occurred_at > Date.parse(e.occurred_at)
    )
      return hold("booking_history");
    if (
      !cancellation &&
      (!e.evidence.start ||
        (e.source === "microsoft_bookings" &&
          e.evidence.end &&
          Date.parse(e.evidence.end) <= Date.parse(e.evidence.start)))
    )
      return hold("schedule");
  }
  if (!cancellation) {
    if (
      c.suppressed ||
      c.outreach_excluded ||
      c.outreach_status === "not_interested" ||
      c.email_status === "suppressed"
    )
      return hold("suppressed");
    const company = "company" in e.evidence ? normalized(e.evidence.company) : null;
    if (company && ![normalized(c.legal_name), normalized(c.operating_name)].includes(company))
      return hold("company");
    if (
      (e.source === "pgi_page" && e.evidence.rep && normalized(e.evidence.rep) !== normalized(c.code)) ||
      (c.registered_rep && c.registered_rep !== c.rep_id) ||
      (!c.rep_id && c.tags?.includes("rep_managed"))
    )
      return hold("rep");
  }
  const kind = cancellation
    ? "booking_cancelled"
    : e.kind === "updated"
      ? "booking_updated"
      : booking
        ? "booked"
        : e.kind;
  const result = await appendActivity(db, {
    source: e.source,
    account: e.account,
    externalId: e.id,
    occurredAt: e.occurred_at,
    contactId: c.id,
    companyId: c.company_id,
    kind,
    verified: true,
    channel: booking ? "booking" : "linkedin",
    messageId: e.external_id,
    campaign: ("campaign" in e.evidence && e.evidence.campaign) || undefined,
    reason: kind === "booked" ? "booked a PGI meeting" : undefined,
    audit: { revision: e.revision, receivedAt: e.received_at, staffResolved: !!e.resolution },
  });
  if (result !== "recorded") throw Error("bf_evidence_conflict");
  await db.query(
    `UPDATE bi_pgi_bf_events SET state='applied',reason=NULL,contact_id=$2,company_id=$3 WHERE id=$1`,
    [e.id, c.id, c.company_id],
  );
  if (booking) {
    await db.query("INSERT INTO bi_engagement(contact_id) VALUES ($1) ON CONFLICT DO NOTHING", [c.id]);
    await db.query(
      `UPDATE bi_engagement SET (bf_booked_at,bf_meeting_at)=(
    SELECT occurred_at,(details->>'start')::timestamptz FROM bi_pgi_bf_bookings
    WHERE contact_id=$1 AND kind<>'cancelled' ORDER BY occurred_at DESC,id LIMIT 1)
    WHERE contact_id=$1`,
      [c.id],
    );
    await db.query(
      `UPDATE bi_engagement e SET stage=${STAGE_SQL},stage_at=${STAGE_AT_SQL},updated_at=now()
     WHERE contact_id=$1`,
      [c.id],
    );
  }
  return "applied";
}

export async function ingest(pool: Pool, e: Event) {
  return transaction(pool, async (db) => {
    const inserted = await db.query(
      `INSERT INTO bi_pgi_bf_events(id,source,account,external_id,revision,kind,occurred_at,payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
      [e.id, e.source, e.account, e.external_id, e.revision, e.kind, e.occurred_at, e],
    );
    if (!inserted.rowCount) {
      const same = await db.query("SELECT FROM bi_pgi_bf_events WHERE id=$1 AND payload=$2::jsonb", [e.id, e]);
      if (!same.rowCount) throw Error("bf_revision_conflict");
      return "duplicate";
    }
    return apply(db, e);
  });
}

export async function reviewBf(pool: Pool, id: string, actor: string, action: "retry" | "dismiss") {
  return transaction(pool, async (db) => {
    const row = (
      await db.query(
        `UPDATE bi_pgi_bf_events SET reviewed_by=$2,reviewed_at=now(),
     state=CASE WHEN $3='dismiss' THEN 'dismissed' ELSE state END
     WHERE id=$1 AND state='review' RETURNING payload`,
        [id, actor, action],
      )
    ).rows[0];
    if (!row) return null;
    return action === "dismiss" ? "dismissed" : apply(db, row.payload);
  });
}
