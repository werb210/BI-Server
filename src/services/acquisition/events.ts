import { createHash, randomBytes } from "node:crypto";
import { Pool, PoolClient } from "pg";
import { z } from "zod";
import { syncRegister, type Db } from "../pgiRegister/register";
import { STAGE_SQL } from "../engagement/engagement";

export async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

const eventFields = {
  externalId: z.string().trim().min(1).max(200),
  occurredAt: z.iso.datetime({ offset: true }).refine((x) => Date.parse(x) <= Date.now()),
};
export const notification = z.strictObject({
  ...eventFields,
  channel: z.enum(["linkedin", "email"]),
  account: z.string().min(1).max(150),
  enrollmentId: z.uuid(),
  messageId: z.string().min(1).max(200),
  contactId: z.uuid(),
  companyId: z.uuid(),
  kind: z.enum(["accepted", "replied", "opt_out", "bounce", "opened", "clicked"]),
  mailboxAuthorized: z.literal(true),
  sourceVerified: z.literal(true),
  confidence: z.number().min(0).max(1),
  identityVerified: z.boolean(),
  substantive: z.boolean(),
  automated: z.boolean(),
  bot: z.boolean(),
  forwarded: z.boolean(),
});
type Notice = z.infer<typeof notification>;

export type Activity = {
  source: string;
  channel: string;
  account: string;
  externalId: string;
  occurredAt: string;
  contactId: string;
  companyId: string;
  kind: string;
  verified: boolean;
  reason?: string;
  campaign?: string;
  messageId?: string;
  audit?: Record<string, unknown>;
};

// All downstream work is inside the same transaction as the unique event.
export async function appendActivity(db: PoolClient, a: Activity) {
  const row = (
    await db.query(
      `SELECT c.*,o.rep_id,o.pgi_control,coalesce(e.owner_user_id,c.outreach_owner_id,c.owner_user_id::text) owner,
   EXISTS(SELECT FROM unnest(c.tags) t WHERE lower(trim(t)) ~ '^(bank|lender)') AND
   NOT EXISTS(SELECT FROM unnest(c.tags) t WHERE lower(trim(t)) LIKE 'broker%') lender,
   EXISTS(SELECT FROM bi_suppressions s WHERE (s.contact_id=c.id OR lower(s.email)=lower(c.email) OR lower(s.identifier)=lower(c.email))
     AND s.reason ~* 'unsubscribe|opt_out|spam|complaint') opted_out
   FROM bi_contacts c JOIN bi_companies co ON co.id=c.company_id
   LEFT JOIN bi_pgi_owners o ON o.company_id=c.company_id LEFT JOIN bi_engagement e ON e.contact_id=c.id
   WHERE c.id=$1 AND c.company_id=$2 FOR UPDATE OF co`,
      [a.contactId, a.companyId],
    )
  ).rows[0];
  if (!row) return "unmatched";
  const reason = a.verified && row.lender && !row.opted_out && !row.outreach_excluded ? a.reason : undefined;
  const event = await db.query(
    `INSERT INTO bi_pgi_evidence(company_id,contact_id,rep_id,source,channel,account,external_id,
  kind,reason,occurred_at,verified,qualifying,campaign,message_id,consent,audit)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
  ON CONFLICT DO NOTHING RETURNING id`,
    [
      row.company_id,
      row.id,
      row.rep_id,
      a.source,
      a.channel,
      a.account,
      a.externalId,
      a.kind,
      reason,
      a.occurredAt,
      a.verified,
      !!reason,
      a.campaign,
      a.messageId,
      { basis: row.marketing_consent_basis, optedOut: row.opted_out },
      a.audit ?? {},
    ],
  );
  if (!event.rowCount) return "duplicate";
  const id = event.rows[0].id;
  const queue = async (channel: string) =>
    db.query(
      `INSERT INTO bi_pgi_outbox(dedupe,company_id,contact_id,rep_id,owner_id,channel,state,payload)
  VALUES ($1,$2,$3,$4,$5,$6,'manual',$7)`,
      [
        id,
        row.company_id,
        row.id,
        channel === "review" || row.pgi_control === "handoff" ? null : row.rep_id,
        row.owner ?? (a.channel === "linkedin" && !a.source.startsWith("linkedin_") ? a.account : null),
        channel,
        { kind: a.kind, evidence: id },
      ],
    );
  if (!a.verified) {
    if (a.kind === "opt_out" || a.kind === "replied") {
      await db.query(
        "UPDATE bi_flow_members SET status='stopped',stop_reason='identity_review',next_at=NULL,next_key=NULL WHERE contact_id=$1 AND status IN ('queued','active')",
        [row.id],
      );
    }
    await queue("review");
    return "review";
  }
  const detail = { channel: a.channel, source: a.source, evidence: id };
  await db.query(
    `INSERT INTO bi_engagement_events(contact_id,kind,detail,at,evidence_id) VALUES ($1,$2,$3,$4,$5)`,
    [row.id, a.kind, detail, a.occurredAt, id],
  );
  await db.query(
    `INSERT INTO bi_contact_activity(id,contact_id,actor_name,event_type,outcome,body,meta,occurred_at)
  VALUES(gen_random_uuid(),$1,'PGI','note',$2,$3,$4,$5)`,
    [row.id, a.kind, `PGI ${a.channel}: ${a.kind}`, detail, a.occurredAt],
  );
  if (["replied", "message_notice", "lead"].includes(a.kind)) await queue("human");
  if (a.kind === "bounce" || a.kind === "opt_out") {
    await db.query(
      `INSERT INTO bi_suppressions(contact_id,email,identifier,channel,reason) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [
        row.id,
        row.email,
        row.email || row.id,
        a.kind === "bounce" ? "email" : "all",
        a.kind === "bounce" ? "bounce" : "unsubscribe",
      ],
    );
  }
  const stop = [
    "replied",
    "message_notice",
    "lead",
    "opt_out",
    "booked",
    "met",
    "signed_up",
    "intake_sent",
  ].includes(a.kind);
  if (stop || a.kind === "bounce") {
    await db.query(
      `UPDATE bi_flow_members SET status='stopped',stop_reason=$2,next_at=NULL,next_key=NULL
    WHERE contact_id=$1 AND status IN ('queued','active')`,
      [row.id, a.kind],
    );
    await db.query(
      `UPDATE bi_pgi_outbox SET state='cancelled',updated_at=now(),error=$2 WHERE company_id=$1
   AND state IN ('pending','manual','claimed') AND channel NOT IN ('review','human')`,
      [row.company_id, a.kind],
    );
  }
  if (stop) {
    await db.query(
      `UPDATE bi_li_enrollments SET status='stopped',replied_at=CASE WHEN $2='replied' THEN $3 ELSE replied_at END
   WHERE contact_id=$1 AND status='active'`,
      [row.id, a.kind, a.occurredAt],
    );
    await db.query(
      `UPDATE bi_sequence_enrollments SET status='paused',paused_reason=$2,next_step_at=NULL WHERE contact_id=$1 AND status='active'`,
      [row.id, a.kind],
    );
  }
  // Do not promote a generic visit, open, or ambiguous notification into a legacy qualifying column.
  if (a.kind === "replied" || reason) {
    await db.query(`INSERT INTO bi_engagement(contact_id) VALUES($1) ON CONFLICT DO NOTHING`, [row.id]);
    await db.query(
      `UPDATE bi_engagement SET
   replied_at=CASE WHEN $2='replied' THEN least(replied_at,$3) ELSE replied_at END,
   last_reply_at=CASE WHEN $2='replied' THEN greatest(last_reply_at,$3) ELSE last_reply_at END,
   clicked_at=CASE WHEN $2='clicked' THEN least(clicked_at,$3) ELSE clicked_at END WHERE contact_id=$1`,
      [row.id, a.kind, a.occurredAt],
    );
    await db.query(`UPDATE bi_engagement e SET stage=${STAGE_SQL},updated_at=now() WHERE contact_id=$1`, [row.id]);
  }
  if (reason) await syncRegister(db);
  return "recorded";
}

export async function receiveNotice(pool: Pool, n: Notice) {
  return transaction(pool, async (db) => {
    const li = n.channel === "linkedin";
    if ((li && ["clicked", "opened", "bounce"].includes(n.kind)) || (!li && n.kind === "accepted"))
      return "unmatched";
    const match = await db.query(
      li
        ? `SELECT l.sequence_id campaign FROM bi_li_enrollments l JOIN bi_li_actions a ON a.enrollment_id=l.id
     WHERE l.id=$1 AND l.contact_id=$2 AND l.assigned_to=$3 AND a.done_by=$3 AND a.outcome='sent'
      AND a.id::text=$4 AND a.done_at<=$5 AND a.kind IN ('invite','message','inmail') AND ($6<>'accepted' OR a.kind='invite') AND a.contact_id=l.contact_id AND a.sequence_id=l.sequence_id`
        : `SELECT m.flow_id campaign FROM bi_flow_members m JOIN bi_flows f ON f.id=m.flow_id
     JOIN bi_contacts c ON c.id=m.contact_id
     WHERE m.id=$1 AND m.contact_id=$2 AND $6::text<>'accepted' AND f.audience='lender' AND lower(f.reply_to)=lower($3) AND $4=ANY(m.sent_keys)
       AND m.first_sent_at<=$5 AND lower(m.email)=lower(c.email)
       AND NOT EXISTS(SELECT FROM bi_contacts d WHERE d.id<>c.id AND lower(m.email) IN (lower(d.email),lower(d.secondary_email)))`,
      [n.enrollmentId, n.contactId, n.account, n.messageId, n.occurredAt, n.kind],
    );
    if (match.rowCount !== 1) return "unmatched";
    const verified = n.confidence >= 0.98 && n.identityVerified && !n.forwarded && !n.automated && !n.bot;
    const reason =
      n.kind === "replied" && n.substantive
        ? li
          ? "replied on LinkedIn"
          : "replied"
        : n.kind === "clicked"
          ? "clicked a link"
          : undefined;
    const result = await appendActivity(db, {
      ...n,
      source: "bf-server",
      verified,
      reason,
      campaign: match.rows[0].campaign,
      audit: {
        confidence: n.confidence,
        mailboxAuthorized: n.mailboxAuthorized,
        identity: n.identityVerified,
        automated: n.automated,
        forwarded: n.forwarded,
        bot: n.bot,
        substantive: n.substantive,
      },
    });
    if (result === "recorded" && li && n.kind === "accepted") {
      await db.query(
        "UPDATE bi_contacts SET linkedin_status='connected',linkedin_status_at=$2,linkedin_status_by=$3 WHERE id=$1 AND linkedin_status='invited'",
        [n.contactId, n.occurredAt, n.account],
      );
    }
    return result;
  });
}

const pages = ["/", "/us-lenders", "/questions", "/us-brokers", "/lenders", "/brokers"];
export function safePage(value: string) {
  try {
    const url = new URL(value);
    return (
      url.origin === "https://www.boreal.insure" &&
      !url.username &&
      !url.password &&
      !url.search &&
      (!url.hash || url.hash === "#how") &&
      pages.includes(url.pathname)
    );
  } catch {
    return false;
  }
}
export const digest = (t: string) => createHash("sha256").update(t).digest("hex");
export async function campaignLink(db: Db, contact: string, campaign: string, destination: string) {
  if (!safePage(destination)) throw Error("invalid_destination");
  const token = randomBytes(32).toString("base64url");
  const saved = await db.query(
    `INSERT INTO bi_pgi_tokens(digest,contact_id,company_id,campaign,destination,expires_at)
  SELECT $1,id,company_id,$3,$4,now()+interval '30 days' FROM bi_contacts WHERE id=$2 AND company_id IS NOT NULL RETURNING digest`,
    [digest(token), contact, campaign, destination],
  );
  if (!saved.rowCount) throw Error("unmatched");
  const url = new URL(destination);
  url.searchParams.set("pgi", token);
  return { url: url.toString(), digest: digest(token) };
}
export const visit = z.strictObject({
  ...eventFields,
  token: z.string().regex(/^[\w-]{43}$/),
  page: z.string().max(200),
  consent: z.boolean(),
  bot: z.boolean(),
  prefetch: z.boolean(),
  forwarded: z.boolean(),
  identityVerified: z.boolean(),
});
export async function recordVisit(pool: Pool, v: z.infer<typeof visit>) {
  if (!v.consent || !v.identityVerified || v.bot || v.prefetch || v.forwarded || !safePage(v.page))
    return "anonymous";
  return transaction(pool, async (db) => {
    const link = (
      await db.query(
        `SELECT * FROM bi_pgi_tokens WHERE digest=$1 AND revoked_at IS NULL AND expires_at>now()
   AND $2::timestamptz BETWEEN date_trunc('milliseconds', expires_at-interval '30 days') AND expires_at FOR SHARE`,
        [digest(v.token), v.occurredAt],
      )
    ).rows[0];
    if (!link) return "anonymous";
    return appendActivity(db, {
      ...v,
      source: "bi-website",
      account: "bi-website",
      channel: "website",
      kind: "visit",
      verified: true,
      contactId: link.contact_id,
      companyId: link.company_id,
      campaign: link.campaign,
      audit: { page: v.page, consent: true },
    });
  });
}
