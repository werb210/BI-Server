import { backfillHistory } from "../services/acquisition/history";
import type { Pool, PoolClient } from "pg";
import { pool } from "../db";
import { logger } from "../platform/logger";
import {
  graphApproved,
  approvedFlow,
  businessEmail,
  enabled,
  emailReady,
  list,
  live,
  permitted,
  prospectSql,
} from "../services/acquisition/policy";
import { enrichmentResult, type ProviderRequest } from "../services/acquisition/providers";
import { appendActivity, transaction } from "../services/acquisition/events";
import { syncRegister } from "../services/pgiRegister/register";
import { advanceAll, graphOf, markStep, mine } from "../services/linkedin/sequences";
import { isSendableAt } from "../services/sequenceSchedule";
import { FLOW_WINDOW } from "../services/flows/flowEngine";
import { deliverGraphEmail } from "./flowWorker";

type Route = { path: string; reason: string; key?: string; payload?: Record<string, string> };
const budget = () => Number(process.env.PGI_DAILY_CENTS);
const price = () => Number(process.env.PGI_LOOKUP_CENTS);
function canEnrich() {
  return (
    !!process.env.PGI_CONTRACTED_PROVIDER &&
    Number.isSafeInteger(price()) &&
    price() > 0 &&
    Number.isSafeInteger(budget()) &&
    budget() >= price()
  );
}
async function decide(db: PoolClient, c: any, provider?: ProviderRequest): Promise<Route> {
  const none = (reason: string) => ({ path: "none", reason });
  if (!c.company_id) return none("missing_company");
  if (!c.lender) return none("outside_audience");
  if (c.ambiguous) return none("ambiguous_identity");
  if (c.email_block && c.linkedin_block && c.ads_block) return none(c.email_block);
  if (c.reached && !c.email_block) return none("previously_emailed");
  if (emailReady(c)) {
    const flows = await db.query(
      `SELECT id flow_id,emails,link_url,booking_url,from_name,reply_to FROM bi_flows
    WHERE status='active' AND audience='lender' AND market IN ('ALL',upper($1))
      AND ($2::text IS NULL OR owner_user_id=$2) ORDER BY market='ALL',id`,
      [c.country, c.owner_id],
    );
    const f = flows.rows.find(approvedFlow);
    return f
      ? { path: "email", reason: "verified_business", key: f.flow_id, payload: { flow: f.flow_id } }
      : none("no_approved_flow");
  }
  if (
    !c.email_block &&
    !c.cached &&
    provider &&
    canEnrich() &&
    permitted(c, "enrich") &&
    permitted(c, "email") &&
    (!c.email || !["bounced", "invalid"].includes(c.email_status))
  ) {
    const spent = await db.query(`SELECT coalesce(sum(cost_cents),0) spent FROM bi_pgi_enrichment
      WHERE requested_at>=date_trunc('day',now(),'UTC')`);
    if (Number(spent.rows[0].spent) + price() <= budget())
      return { path: "enrich", reason: "lookup", key: new Date().toISOString().slice(0, 10) };
  }
  if (permitted(c, "linkedin") && (c.linkedin_url || c.linkedin_sales_url || c.full_name)) {
    if (c.connection_owner && c.owner_id !== c.connection_owner) return none("connection_owned_elsewhere");
    return { path: "linkedin", reason: "manual_linkedin", key: c.owner_id || "staff" };
  }
  if (permitted(c, "ads") && provider && process.env.PGI_BF_AD_AUDIENCE)
    return { path: "ads", reason: "bf_audience", key: process.env.PGI_BF_AD_AUDIENCE };
  if (permitted(c, "ads") && !provider) return none("bf_contact_ads_unavailable");
  if (permitted(c, "enrich") && !provider) return none("bf_enrichment_unavailable");
  return none(c.email_block || c.linkedin_block || "no_permitted_channel");
}

// A rotating cursor is implicit in evaluated_at. Changes are re-evaluated without
// an unbounded table scan in application memory.
export async function evaluate(db: PoolClient, dry: boolean, provider?: ProviderRequest) {
  const contacts = await db.query(
    prospectSql +
      ` LEFT JOIN bi_pgi_routes r ON r.contact_id=c.id
 ORDER BY r.evaluated_at NULLS FIRST,c.id LIMIT 100`,
    [null],
  );
  const decisions = [];
  for (const c of contacts.rows) {
    const route = await decide(db, c, provider);
    decisions.push({ contact: c.id, ...route });
    if (dry) continue;
    await db.query(
      `INSERT INTO bi_pgi_routes(contact_id,path,reason) VALUES($1,$2,$3)
   ON CONFLICT(contact_id) DO UPDATE SET path=$2,reason=$3,evaluated_at=clock_timestamp()`,
      [c.id, route.path, route.reason],
    );
    await db.query(
      `UPDATE bi_pgi_outbox SET state='cancelled',updated_at=now(),error='policy_changed'
     WHERE contact_id=$1 AND channel='linkedin' AND state='manual' AND ($2<>'linkedin' OR payload->>'routedOwner' IS DISTINCT FROM $3)`,
      [c.id, route.path, c.owner_id],
    );
    if (route.path === "none") continue;
    await db.query(
      `INSERT INTO bi_pgi_outbox(dedupe,company_id,contact_id,rep_id,owner_id,channel,payload)
   VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [
        [route.path, c.id, route.key].join(":"),
        c.company_id,
        c.id,
        c.pgi_control === "handoff" ? null : c.rep_id,
        c.owner_id,
        route.path,
        { ...route.payload, routedOwner: c.owner_id },
      ],
    );
  }
  return decisions;
}

export async function queueGraph(db: PoolClient) {
  const teams =
    await db.query(`SELECT DISTINCT s.id,s.graph,s.team,s.created_by,e.assigned_to FROM bi_li_sequences s
   JOIN bi_li_enrollments e ON e.sequence_id=s.id WHERE e.status='active' AND s.status='active' AND e.assigned_to IS NOT NULL`);
  for (const s of teams.rows) {
    const me = { id: s.assigned_to, name: null };
    if (graphApproved(s.id, s.graph) && mine(s, me))
      await advanceAll(db, [{ ...s, g: graphOf(s) }], me, new Date());
  }
  const due = await db.query(`SELECT e.id,e.contact_id,e.sequence_id,e.assigned_to,e.node_id,s.graph,c.company_id
  FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id=e.sequence_id JOIN bi_contacts c ON c.id=e.contact_id
  WHERE e.status='active' AND s.status='active' AND e.assigned_to IS NOT NULL AND s.graph->'nodes'->e.node_id->>'kind'='email'
   AND NOT EXISTS(SELECT FROM bi_pgi_outbox j WHERE j.dedupe=concat('graph:',e.id,':',e.node_id)) LIMIT 100`);
  for (const e of due.rows) {
    if (!graphApproved(e.sequence_id, e.graph)) continue;
    await db.query(
      `INSERT INTO bi_pgi_outbox(dedupe,company_id,contact_id,owner_id,channel,payload)
   VALUES ($1,$2,$3,$4,'graph',$5) ON CONFLICT DO NOTHING`,
      [`graph:${e.id}:${e.node_id}`, e.company_id, e.contact_id, e.assigned_to, { member: e.id, node: e.node_id }],
    );
  }
}

async function enrich(db: PoolClient, c: any, j: any, request: ProviderRequest) {
  // Reserve the maximum fee under the same cross-instance budget lock.
  await db.query("SELECT pg_advisory_xact_lock(649001)");
  const cost = price();
  const reserved = await db.query(
    `INSERT INTO bi_pgi_enrichment(request_id,contact_id,provider,cost_cents,expires_at)
  SELECT $1,$2,$3,$4,now()+interval '30 days' WHERE
  (SELECT coalesce(sum(cost_cents),0) FROM bi_pgi_enrichment WHERE requested_at>=date_trunc('day',now(),'UTC'))+$4::int <= $5
  ON CONFLICT DO NOTHING RETURNING request_id`,
    [j.id, c.id, process.env.PGI_CONTRACTED_PROVIDER, cost, budget()],
  );
  if (!reserved.rowCount) return "cancelled";
  let r;
  try {
    r = enrichmentResult.parse(await request("enrich", j.id, c.id, cost));
    if (r.provider !== process.env.PGI_CONTRACTED_PROVIDER || r.costCents > cost) throw Error("provider_contract");
  } catch {
    // A provider may already have charged. Keep the reservation until expiry,
    // even on a timeout. Fall back to another permitted route on re-evaluation.
    await db.query("UPDATE bi_pgi_enrichment SET result='uncertain' WHERE request_id=$1", [j.id]);
    return "dead";
  }
  if (!r) throw Error("missing_result");
  const email = r.email?.trim().toLowerCase();
  const verified = r.verifiedBusiness && businessEmail(email);
  let applied = false;
  if (verified) {
    const saved = await db.query(
      `UPDATE bi_contacts SET email=$2,email_status='verified',last_enriched_at=now()
   WHERE id=$1 AND (nullif(trim(email),'') IS NULL OR lower(email)=$2)
   AND NOT EXISTS(SELECT FROM bi_contacts WHERE id<>$1 AND $2 IN (lower(email),lower(secondary_email))) RETURNING id`,
      [c.id, email],
    );
    applied = !!saved.rowCount;
  }
  await db.query("UPDATE bi_pgi_enrichment SET result=$2,email=$3,cost_cents=$4 WHERE request_id=$1", [
    j.id,
    applied ? "verified" : "unavailable",
    verified ? email : null,
    r.costCents,
  ]);
  return "done";
}

async function execute(
  db: PoolClient,
  j: any,
  request: ProviderRequest | undefined,
  send: typeof deliverGraphEmail,
) {
  const c = (
    await db.query(prospectSql + " WHERE c.id=$2 FOR UPDATE OF c", [j.payload.member ?? null, j.contact_id])
  ).rows[0];
  if (!c || c.company_id !== j.company_id || !live()) return "cancelled";
  if (j.channel === "graph") {
    const enrollment = (
      await db.query(
        `SELECT s.graph,s.team,s.created_by,e.assigned_name,e.sequence_id FROM bi_li_enrollments e JOIN bi_li_sequences s ON s.id=e.sequence_id
    WHERE e.id=$1 AND e.node_id=$2 AND e.assigned_to=$3 AND e.contact_id=$4 AND s.status='active' AND e.status='active'
    FOR UPDATE OF e,s`,
        [j.payload.member, j.payload.node, j.owner_id, c.id],
      )
    ).rows[0];
    if (
      !enrollment ||
      !mine(enrollment, { id: j.owner_id, name: null }) ||
      !emailReady(c) ||
      !graphApproved(enrollment.sequence_id, enrollment.graph)
    )
      return "cancelled";
    const node = graphOf(enrollment).nodes[j.payload.node];
    if (node?.kind !== "email" || !node.subject || !node.text) return "cancelled";
    await send({ ...c, sender_name: enrollment.assigned_name }, node.subject, node.text, j.id, j.owner_id);
    if (!(await markStep(db, j.payload.member, "sent", j.owner_id, null))) throw Error("ownership_changed");
  } else {
    const decision = await decide(db, c, request);
    if (
      decision.path !== j.channel ||
      c.owner_id !== j.owner_id ||
      (c.pgi_control === "handoff" ? null : c.rep_id) !== j.rep_id
    )
      return "cancelled";
    if (j.channel === "email") {
      if (decision.payload?.flow !== j.payload.flow) return "cancelled";
      const inserted = await db.query(
        `INSERT INTO bi_flow_members(flow_id,contact_id,email,pgi_managed)
     VALUES($1,$2,lower(trim($3)),true) ON CONFLICT DO NOTHING RETURNING id`,
        [j.payload.flow, c.id, c.email],
      );
      if (!inserted.rowCount) return "cancelled";
    } else if (j.channel === "linkedin") return "manual";
    else if (request && j.channel === "enrich") return enrich(db, c, j, request);
    else if (request && j.channel === "ads") await request("ads", j.id, c.id);
    else return "cancelled";
  }
  await appendActivity(db, {
    contactId: c.id,
    companyId: c.company_id,
    account: j.owner_id ?? "bi",
    source: "acquisition",
    channel: j.channel,
    externalId: j.id,
    kind: j.channel === "email" ? "enrolled" : "sent",
    occurredAt: new Date().toISOString(),
    verified: true,
    campaign: j.payload.flow ?? j.payload.member,
  });
  return "done";
}

export async function drainOne(p: Pool, request?: ProviderRequest, send = deliverGraphEmail, now = new Date()) {
  if (!live()) return false;
  const j = (
    await p.query(
      `UPDATE bi_pgi_outbox SET state='claimed',updated_at=now(),attempts=attempts+1
  WHERE id=(SELECT id FROM bi_pgi_outbox WHERE state='pending' AND due_at<=now() AND (channel<>'graph' OR $1)
    ORDER BY due_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
      [isSendableAt(now, FLOW_WINDOW)],
    )
  ).rows[0];
  if (!j) return false;
  try {
    await transaction(p, async (db) => {
      const locked = await db.query(
        "SELECT id FROM bi_pgi_outbox WHERE id=$1 AND state='claimed' AND attempts=$2 FOR UPDATE",
        [j.id, j.attempts],
      );
      if (!locked.rowCount) return;
      const state = await execute(db, j, request, send);
      await db.query("UPDATE bi_pgi_outbox SET state=$2,updated_at=now(),error=NULL WHERE id=$1", [j.id, state]);
    });
  } catch {
    // Graph email transport has no provider idempotency guarantee. Never resend an uncertain message.
    await p.query(
      `UPDATE bi_pgi_outbox SET state=CASE WHEN channel='graph' THEN 'uncertain' WHEN attempts>=4 THEN 'dead' ELSE 'pending' END,
   error='execution_failed',updated_at=now(),due_at=now()+interval '1 minute'*power(2,attempts)
   WHERE id=$1 AND state='claimed' AND attempts=$2`,
      [j.id, j.attempts],
    );
  }
  return true;
}

export async function acquisitionTick(p: Pool) {
  if (!enabled()) return [];
  const dry = !live();
  const routes = await transaction(p, async (db) => {
    if (!(await db.query("SELECT pg_try_advisory_xact_lock(649002) ok")).rows[0].ok) return [];
    if (!dry) {
      await db.query(`UPDATE bi_pgi_outbox SET state=CASE WHEN channel='graph' THEN 'uncertain' WHEN attempts>=4 THEN 'dead' ELSE 'pending' END
    WHERE state='claimed' AND updated_at<now()-interval '10 minutes'`);
      await backfillHistory(db);
      await syncRegister(db);
      await queueGraph(db);
    }
    return evaluate(db, dry);
  });
  if (!dry) for (let i = 0; i < 25 && (await drainOne(p)); i++) {}
  return routes;
}
export function startAcquisition() {
  if (!enabled()) return;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await acquisitionTick(pool);
    } catch (error) {
      logger.error({ error }, "pgi.acquisition.failed");
    } finally {
      busy = false;
    }
  }, 60000).unref();
}
