// BI_SERVER_PGI_REGISTER_v1 (Todd 2026-11-29) - the register of banks and lenders Boreal Risk Management introduced,
// with the evidence for each, for PGI America (Craig) to see on a read-only page; and the partner intake on boreal.insure.
//
// A lender or bank firm goes on the register the first time one of its people really engages: a real click (bank
// scanner clicks are already dropped), a reply, a booked call, a meeting, a demo, or opening or sending the intake.
// Meeting a lender or bank person at one of our marketing events also registers the firm.
// Being emailed alone does not register a firm. The register date is frozen when the firm goes on.
// Brokers are left off until Todd settles the broker arrangement with Craig.
import crypto from "node:crypto";
import { repStageLabel, repStageRank } from "../fieldReps"; // BI_SERVER_REP_STAGES_v1

export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

const LENDER_TAG_SQL = (alias: string) =>
  `EXISTS (SELECT 1 FROM unnest(coalesce(${alias}.tags, '{}')) t WHERE lower(btrim(t)) LIKE 'lender%' OR lower(btrim(t)) LIKE 'bank%')`;

// Keep the historical contract separate from provider notifications. A stop flag or a
// mutable "connected" status is never proof of a conversation.
const legacy = `
  WITH candidates(company_id,contact_id,at,kind,reason,rep_id,channel,origin,ref,campaign) AS (
    SELECT coalesce(c.company_id,f.company_id),f.contact_id,f.created_at,'introduced',
      'introduced by Boreal''s rep',f.rep_id,'field','field_contact',f.id::text,NULL::text
    FROM bi_field_contacts f LEFT JOIN bi_contacts c ON c.id=f.contact_id
    WHERE f.source IN ('manual','card') AND coalesce(f.audience,'') NOT IN ('broker','other')
    UNION ALL
    SELECT coalesce(c.company_id,f.company_id),f.contact_id,s.at,s.stage,
      CASE s.stage WHEN 'meeting_booked' THEN 'booked a call' WHEN 'meeting_held' THEN 'met with us' END,
      f.rep_id,'field','rep_stage',s.id::text,NULL
    FROM bi_field_contact_stages s JOIN bi_field_contacts f ON f.id=s.field_contact_id
    LEFT JOIN bi_contacts c ON c.id=f.contact_id WHERE f.audience='lender'
    UNION ALL
    SELECT c.company_id,c.id,m.met_at,'met','met at '||ev.name,ev.rep_id,'field','event',m.id::text,ev.id::text
    FROM bi_marketing_event_contacts m JOIN bi_marketing_events ev ON ev.id=m.event_id
    JOIN bi_contacts c ON c.id=m.contact_id WHERE m.audience IN ('lender','bank')
    UNION ALL
    SELECT c.company_id,c.id,x.at,x.kind,x.reason,NULL,x.channel,'engagement',c.id::text||':'||x.kind,e.flow_id::text
    FROM bi_engagement e JOIN bi_contacts c ON c.id=e.contact_id
    CROSS JOIN LATERAL (VALUES (e.clicked_at,'clicked','clicked a link','email'),
      (e.booked_at,'booked','booked a call','booking'),(e.met_at,'met','met with us','meeting'),
      (e.demo_at,'demo','had a demo','meeting')) x(at,kind,reason,channel)
    WHERE ${LENDER_TAG_SQL("c")} AND (x.kind<>'clicked' OR NOT EXISTS (
      SELECT FROM bi_contacts dup WHERE dup.id<>c.id AND lower(btrim(dup.email))=lower(btrim(c.email))))
    UNION ALL
    SELECT c.company_id,c.id,v.at,'replied','replied',NULL,'email','mail_reply',v.id::text,v.detail->>'flow'
    FROM bi_engagement_events v JOIN bi_contacts c ON c.id=v.contact_id
    WHERE v.kind='replied' AND v.detail->>'verified'='true' AND ${LENDER_TAG_SQL("c")}
    UNION ALL
    SELECT c.company_id,c.id,a.done_at,'replied','replied on LinkedIn',NULL,'linkedin','li_reply',a.id::text,a.sequence_id::text
    FROM bi_li_actions a JOIN bi_li_enrollments l ON l.id=a.enrollment_id AND l.contact_id=a.contact_id AND l.sequence_id=a.sequence_id
    JOIN bi_contacts c ON c.id=a.contact_id
    WHERE a.kind='reply' AND a.outcome='replied' AND a.substantive AND a.done_by=l.assigned_to AND ${LENDER_TAG_SQL("c")}
    UNION ALL
    SELECT c.company_id,c.id,q.created_at,'question','asked a PGI question on our website',NULL,'website','kb',q.id::text,NULL
    FROM bi_kb_questions q JOIN bi_contacts c ON c.id=q.contact_id
    WHERE q.role IN ('lender','bank') AND q.status<>'rejected' AND q.source='website'
      AND lower(btrim(c.email))=lower(btrim(q.asker_email)) AND btrim(q.question)<>''
      AND coalesce(q.user_agent,'') !~* 'bot|crawler|prefetch|spider|preview'
      AND NOT EXISTS (SELECT FROM bi_contacts d WHERE d.id<>c.id AND lower(btrim(d.email))=lower(btrim(q.asker_email)))
    UNION ALL
    SELECT coalesce(i.company_id,c.company_id),i.contact_id,x.at,x.kind,x.reason,NULL,'website','intake',i.id::text||':'||x.kind,NULL
    FROM bi_partner_intakes i LEFT JOIN bi_contacts c ON c.id=i.contact_id
    CROSS JOIN LATERAL (VALUES (i.opened_at,'intake_opened','opened the partner intake'),
       (i.submitted_at,'intake_sent','sent the partner intake')) x(at,kind,reason)
    WHERE coalesce(i.answers->>'kind','')<>'broker' AND i.contact_id IS NOT NULL
      AND (i.company_id IS NULL OR i.company_id=c.company_id)
      AND (i.submitted_at IS NULL OR lower(btrim(i.email))=lower(btrim(c.email)))
      AND (x.kind='intake_opened' OR (i.consent_at IS NOT NULL AND i.attested_at IS NOT NULL))
  )
  SELECT v.*,coalesce(v.rep_id,o.rep_id) credit,c.marketing_consent_basis basis
  FROM candidates v JOIN bi_companies co ON co.id=v.company_id LEFT JOIN bi_contacts c ON c.id=v.contact_id
  LEFT JOIN bi_pgi_owners o ON o.company_id=v.company_id
  WHERE v.at<=now() AND (v.contact_id IS NULL OR c.company_id=v.company_id)
    AND NOT coalesce(c.outreach_excluded,false)
    AND NOT EXISTS (SELECT FROM bi_engagement stop WHERE stop.contact_id=c.id AND stop.reply_kind='unsubscribe' AND stop.lost_at<=v.at)
    AND NOT EXISTS (SELECT FROM unnest(c.tags) t WHERE lower(btrim(t)) LIKE 'broker%')
    AND NOT EXISTS (SELECT FROM bi_suppressions s WHERE (s.contact_id=c.id OR lower(s.email)=lower(c.email)
      OR lower(s.identifier)=lower(c.email)) AND s.reason ~* 'unsubscribe|opt_out|complaint|spam' AND s.created_at<=v.at)
`;

// INSERT RETURNING and the previous snapshot are disjoint. Register in the same
// statement, including on a fresh database. Freeze the winner even on late replay.
export async function syncRegister(db: Db): Promise<number> {
  const r = await db.query(`
    WITH incoming AS (
      INSERT INTO bi_pgi_evidence(company_id,contact_id,rep_id,source,channel,account,external_id,
        occurred_at,kind,reason,verified,qualifying,campaign,consent,audit)
      SELECT company_id,contact_id,credit,origin,channel,'bi',ref,at,kind,reason,true,reason IS NOT NULL,
        campaign,jsonb_build_object('basis',basis),jsonb_build_object('record',ref)
      FROM (${legacy}) eligible ORDER BY origin,ref
      ON CONFLICT DO NOTHING RETURNING *
    ), eligible AS (
      SELECT * FROM incoming WHERE qualifying UNION ALL SELECT * FROM bi_pgi_evidence WHERE verified AND qualifying
    )
    INSERT INTO bi_pgi_register(company_id,registered_at,registered_reason,rep_id,evidence_id)
    SELECT DISTINCT ON (v.company_id) v.company_id,v.occurred_at,v.reason,v.rep_id,v.id
    FROM eligible v JOIN bi_companies co ON co.id=v.company_id
    ORDER BY v.company_id,v.occurred_at,v.source,v.account,v.external_id
    ON CONFLICT (company_id) DO NOTHING`);
  return r.rowCount ?? 0;
}

export async function reconciliation(db: Db) {
  const firms = await db.query(`SELECT r.company_id,c.legal_name,r.registered_at,r.registered_reason,r.withdrawn_at,
    v.reason alternate_reason,v.occurred_at alternate_at,v.channel,v.contact_id,
    (SELECT min(d.accepted_at) FROM bi_pgi_artifacts a JOIN bi_pgi_deliveries d ON d.artifact_id=a.id
      WHERE r.company_id=ANY(a.company_ids) AND a.week_key IS NOT NULL AND d.recipient=a.envelope->>'to') confirmed_send,
    (SELECT min(s.sent_at) FROM bi_pgi_register_sends s WHERE NOT s.is_test AND s.sent_at>=r.listed_at) possible_send
    FROM bi_pgi_register r JOIN bi_companies c ON c.id=r.company_id
    LEFT JOIN LATERAL (SELECT * FROM bi_pgi_evidence WHERE company_id=r.company_id AND verified AND qualifying
      ORDER BY occurred_at,source,account,external_id LIMIT 1) v ON true
    WHERE r.registered_reason='accepted our LinkedIn invitation' ORDER BY r.registered_at`);
  // BF owns these tasks. The old integration didn't persist a BF task ID or completion status.
  const tasks = await db.query(`SELECT a.id activity_id,a.contact_id,a.meta->>'flow_member_id' flow_member_id,
    a.created_at,f.owner_user_id,f.name FROM bi_contact_activity a JOIN bi_flow_members m ON m.id::text=a.meta->>'flow_member_id'
    JOIN bi_flows f ON f.id=m.flow_id WHERE a.actor_name='Email flow' AND a.outcome='clicked'
    AND a.body LIKE 'Clicked a link in the % emails. Call them.' AND m.task_created_at IS NOT NULL`);
  return { firms: firms.rows, bf_tasks_to_verify: tasks.rows };
}

export type RegisterPerson = {
  name: string | null; title: string | null; email: string | null;
  emailed: string | null; opened: string | null; clicked: string | null; replied: string | null;
  call: string | null; demo: string | null; intake_opened: string | null; intake_sent: string | null;
};
export type RegisterRow = {
  evidence?: Record<string, unknown> | null;
  company_id: string; company: string; website: string | null; city: string | null; region: string | null; country: string | null;
  registered_at: string; registered_reason: string; listed_at: string;
  first_emailed: string | null; first_opened: string | null; first_clicked: string | null; first_replied: string | null;
  first_call: string | null; first_demo: string | null; intake_opened: string | null; intake_sent: string | null;
  existing_agreement: boolean | null; existing_agreement_with: string | null;
  stage: string; people: RegisterPerson[];
  /** BI_SERVER_REP_REGISTER_v1 - the field rep credited with the introduction (staff only; not on PGI's page). */
  rep_id: string | null; rep_name: string | null;
  /** BI_SERVER_REP_STAGES_v1 - the furthest stage the rep has recorded for anyone at the firm. */
  rep_stage: string | null;
};

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const minIso = (...v: Array<string | null>): string | null => v.filter(Boolean).sort()[0] ?? null;

/** The furthest point the firm has reached, in plain words. */
export function stageOf(r: Pick<RegisterRow, "intake_sent" | "intake_opened" | "first_demo" | "first_call" | "first_replied" | "first_clicked"> & { rep_stage?: string | null }): string {
  // BI_SERVER_REP_STAGES_v1 - the rep's own record counts too; the further of the two is shown.
  const rs = r.rep_stage ?? null, rank = repStageRank(rs);
  if (rs === "signed_up") return "Partner signed up";
  if (r.intake_sent) return "Intake sent";
  if (rs === "intake_sent") return "Partner intake sent";
  if (r.intake_opened) return "Intake opened";
  if (rs === "meeting_held") return "Meeting held";
  if (r.first_demo) return "Demo";
  if (r.first_call) return "Call or meeting";
  if (rank >= repStageRank("meeting_booked")) return repStageLabel(rs)!;
  if (r.first_replied) return "Replied";
  if (r.first_clicked) return "Clicked";
  if (rs) return repStageLabel(rs) ?? "Engaged";
  return "Engaged";
}

/** The register with its evidence, newest first. */
export async function registerReport(db: Db): Promise<RegisterRow[]> {
  const firms = await db.query(
    `SELECT r.company_id::text, coalesce(nullif(co.operating_name, ''), co.legal_name) AS company, co.website, co.city, co.province,
            co.country, r.registered_at, r.registered_reason, r.listed_at, r.rep_id::text, fr.full_name AS rep_name,
            jsonb_build_object('id',v.id,'contact_id',v.contact_id,'company_id',r.company_id,'channel',v.channel,
              'source',v.source,'account',v.account,'external_id',v.external_id,'campaign',v.campaign,
              'message_id',v.message_id,'verified',v.verified,'received_at',v.received_at,'occurred_at',v.occurred_at) evidence
       FROM bi_pgi_register r LEFT JOIN bi_pgi_evidence v ON v.id=r.evidence_id JOIN bi_companies co ON co.id = r.company_id
       LEFT JOIN bi_field_reps fr ON fr.id = r.rep_id
      WHERE r.withdrawn_at IS NULL
      ORDER BY r.registered_at DESC`,
  );
  if (!firms.rows.length) return [];
  const ids = firms.rows.map((f) => f.company_id);
  const people = await db.query(
    `SELECT c.company_id::text, c.full_name, c.title, c.email, e.sent_at, e.opened_at, e.clicked_at, e.replied_at,
            least(e.booked_at,e.bf_booked_at,e.met_at) AS call_at, e.demo_at, i.opened_at AS intake_opened, i.submitted_at AS intake_sent
       FROM bi_contacts c
       LEFT JOIN bi_engagement e ON e.contact_id = c.id
       LEFT JOIN bi_partner_intakes i ON i.contact_id = c.id
      WHERE c.company_id = ANY($1::uuid[])
        AND (e.contact_id IS NOT NULL OR i.id IS NOT NULL)`,
    [ids],
  );
  const loose = await db.query(
    `SELECT company_id::text, opened_at, submitted_at, existing_agreement, existing_agreement_with, answers
       FROM bi_partner_intakes WHERE company_id = ANY($1::uuid[]) ORDER BY submitted_at DESC NULLS LAST`,
    [ids],
  );
  const repStages = await db.query(
    `SELECT coalesce(c.company_id, f.company_id)::text AS company_id, f.rep_stage FROM bi_field_contacts f LEFT JOIN bi_contacts c ON c.id = f.contact_id
      WHERE coalesce(c.company_id, f.company_id) = ANY($1::uuid[]) AND f.rep_stage IS NOT NULL`, [ids]);
  const furthest = new Map<string, string>();
  for (const x of repStages.rows) {
    const cur = furthest.get(x.company_id);
    if (!cur || repStageRank(x.rep_stage) > repStageRank(cur)) furthest.set(x.company_id, x.rep_stage);
  }
  const byFirm = new Map<string, RegisterPerson[]>();
  for (const p of people.rows) {
    const list = byFirm.get(p.company_id) ?? [];
    list.push({
      name: p.full_name ?? null, title: p.title ?? null, email: p.email ?? null,
      emailed: iso(p.sent_at), opened: iso(p.opened_at), clicked: iso(p.clicked_at), replied: iso(p.replied_at),
      call: iso(p.call_at), demo: iso(p.demo_at), intake_opened: iso(p.intake_opened), intake_sent: iso(p.intake_sent),
    });
    byFirm.set(p.company_id, list);
  }
  return firms.rows.map((f) => {
    const ps = byFirm.get(f.company_id) ?? [];
    const intakes = loose.rows.filter((x) => x.company_id === f.company_id);
    const first = (k: keyof RegisterPerson) => minIso(...ps.map((p) => p[k] as string | null));
    const row: RegisterRow = {
      evidence: f.evidence, company_id: f.company_id, company: f.company, website: f.website ?? null, city: f.city ?? null, region: f.province ?? null,
      country: f.country ?? null, registered_at: iso(f.registered_at)!, registered_reason: f.registered_reason, listed_at: iso(f.listed_at)!,
      first_emailed: first("emailed"), first_opened: first("opened"), first_clicked: first("clicked"), first_replied: first("replied"),
      first_call: first("call"), first_demo: first("demo"),
      intake_opened: minIso(first("intake_opened"), ...intakes.map((x) => iso(x.opened_at))),
      intake_sent: minIso(first("intake_sent"), ...intakes.map((x) => iso(x.submitted_at))),
      existing_agreement: intakes.find((x) => x.existing_agreement !== null)?.existing_agreement ?? null,
      existing_agreement_with: intakes.find((x) => x.existing_agreement_with)?.existing_agreement_with ?? null,
      stage: "", people: ps, rep_id: f.rep_id ?? null, rep_name: f.rep_name ?? null, rep_stage: furthest.get(f.company_id) ?? null,
    };
    row.stage = stageOf(row);
    if (row.stage === "Engaged" && f.registered_reason === "replied on LinkedIn") row.stage = "Replied";
    return row;
  });
}

// ---- private links for the read-only page ----
export const hashToken = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
export function newReportToken(): string { return crypto.randomBytes(24).toString("base64url"); }

/** The link record for a token, if it is live; counts the view. */
export async function openReportLink(db: Db, token: string): Promise<{ id: string; label: string } | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const r = await db.query(
    `UPDATE bi_pgi_report_links SET views = views + 1, last_viewed_at = now()
      WHERE token_hash = $1 AND revoked_at IS NULL RETURNING id::text, label`,
    [hashToken(token)],
  );
  return r.rows[0] ?? null;
}

// ---- the partner intake link in each email ----
const secret = () => {
  const key=process.env.JWT_SECRET || process.env.BI_JWT_SECRET;
  if(!key) throw Error("intake signing secret unavailable");
  return key;
};
const sign = (contactId: string) => crypto.createHmac("sha256", secret()).update(`intake:${contactId}`).digest("base64url").slice(0, 22);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function intakeToken(contactId: string): string { return `${contactId}.${sign(contactId)}`; }
export function contactFromIntakeToken(t: string): string | null {
  const [id, sig] = String(t ?? "").split(".");
  if (!id || !sig || !UUID.test(id) || !/^[A-Za-z0-9_-]{22}$/.test(sig) || t.split(".").length !== 2) return null;
  const want = sign(id);
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want)) ? id : null;
}
export const INTAKE_PAGE = "https://www.boreal.insure/partner-intake";
export function intakeUrl(contactId: string): string { return `${INTAKE_PAGE}?t=${intakeToken(contactId)}`; }

// ---- the intake answers ----
const s = (v: unknown, max = 300): string | null => { const t = String(v ?? "").trim().slice(0, max); return t || null; };
const list = (v: unknown, max = 20): string[] => (Array.isArray(v) ? v.map((x) => s(x, 80)).filter((x): x is string => !!x).slice(0, max) : []);
const person = (v: any) => (v && typeof v === "object" ? { name: s(v.name, 120), title: s(v.title, 120), email: s(v.email, 200), phone: s(v.phone, 40) } : null);

/** Keep only the fields the form asks for, trimmed. */
export function cleanAnswers(b: any) {
  const x = b && typeof b === "object" ? b : {};
  return {
    // BI_SERVER_BROKER_INTAKE_v1 - the broker intake on boreal.insure sends kind "broker" and a broker block.
    kind: x.kind === "broker" ? ("broker" as const) : ("lender" as const),
    broker: x.kind === "broker" ? {
      licensed: s(x.broker?.licensed, 10), deals_per_year: s(x.broker?.deals_per_year, 60), lenders_used: s(x.broker?.lenders_used, 500),
    } : null,
    institution: {
      legal_name: s(x.institution?.legal_name, 200), website: s(x.institution?.website, 200), type: s(x.institution?.type, 60),
      regulator: s(x.institution?.regulator, 120), regulator_id: s(x.institution?.regulator_id, 60),
      head_office: s(x.institution?.head_office, 300), regions: s(x.institution?.regions, 500), country: s(x.institution?.country, 2),
    },
    lending: {
      products: list(x.lending?.products), loan_size: s(x.lending?.loan_size, 120),
      guaranteed_loans_per_year: s(x.lending?.guaranteed_loans_per_year, 60), guarantee_stalls: s(x.lending?.guarantee_stalls, 120),
    },
    people: {
      decision_maker: person(x.people?.decision_maker), signer: person(x.people?.signer), daily: person(x.people?.daily),
      compliance: person(x.people?.compliance), loan_officers: s(x.people?.loan_officers, 20),
    },
    existing: { has_agreement: x.existing?.has_agreement === "yes" ? "yes" : x.existing?.has_agreement === "no" ? "no" : null,
      with: s(x.existing?.with, 200), since: s(x.existing?.since, 40) },
    setup: {
      awareness: list(x.setup?.awareness), loan_system: s(x.setup?.loan_system, 120), connection: s(x.setup?.connection, 40),
      compliance_review: s(x.setup?.compliance_review, 20), review_time: s(x.setup?.review_time, 60),
    },
    submitter: person(x.submitter),
    attest: x.attest === true, consent: x.consent === true,
  };
}
export type IntakeAnswers = ReturnType<typeof cleanAnswers>;

/** What is missing before the intake can be sent (empty when complete). */
export function intakeProblems(a: IntakeAnswers): string[] {
  const p: string[] = [];
  if (!a.institution.legal_name) p.push("Legal name of the institution");
  if (!a.institution.type) p.push("Type of institution");
  if (!a.submitter?.name) p.push("Your name");
  if (!a.submitter?.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.submitter.email)) p.push("Your email");
  if (!a.existing.has_agreement) p.push("Whether you already have an agreement for personal guarantee insurance");
  if (a.existing.has_agreement === "yes" && !a.existing.with) p.push("Who that agreement is with");
  if (!a.attest) p.push("Confirmation that your answers are accurate");
  if (!a.consent) p.push("Consent to be registered with PGI America Ltd.");
  return p;
}

// ---- BI_SERVER_REP_REGISTER_v1 - every contact a field rep brought in, and how far it has got ----
export type RepContactRow = {
  id: string; rep_id: string; rep_name: string; audience: string | null; full_name: string | null; company_name: string | null;
  title: string | null; email: string | null; phone_e164: string | null; source: string; added_at: string;
  emailed: string | null; opened: string | null; clicked: string | null; replied: string | null; call: string | null;
  intake_opened: string | null; intake_sent: string | null; on_register: boolean; registered_at: string | null; credited_to_rep: boolean; stage: string;
  rep_stage: string | null; rep_stage_label: string | null; rep_stage_at: string | null;
};
export async function repContacts(db: Db, repId?: string | null): Promise<RepContactRow[]> {
  const r = await db.query(
    `SELECT f.id::text, f.rep_id::text, fr.full_name AS rep_name, f.audience, f.full_name, coalesce(nullif(f.company_name, ''), co.legal_name) AS company_name,
            f.title, f.email, f.phone_e164, f.source, f.created_at, coalesce(e.sent_at, f.email_sent_at) AS emailed,
            coalesce(e.opened_at, f.email_opened_at) AS opened, e.clicked_at, e.replied_at, least(e.booked_at,e.bf_booked_at,e.met_at) AS call_at,
            i.opened_at AS intake_opened, i.submitted_at AS intake_sent, pr.registered_at, pr.rep_id::text AS register_rep,
            f.rep_stage, f.rep_stage_at
       FROM bi_field_contacts f
       JOIN bi_field_reps fr ON fr.id = f.rep_id
       LEFT JOIN bi_contacts c ON c.id = f.contact_id
       LEFT JOIN bi_companies co ON co.id = coalesce(c.company_id, f.company_id) -- BI_SERVER_REP_FIRMS_v1
       LEFT JOIN bi_engagement e ON e.contact_id = f.contact_id
       LEFT JOIN bi_partner_intakes i ON i.contact_id = f.contact_id
       LEFT JOIN bi_pgi_register pr ON pr.company_id = coalesce(c.company_id, f.company_id) AND pr.withdrawn_at IS NULL
      WHERE ($1::uuid IS NULL OR f.rep_id = $1::uuid)
      ORDER BY f.created_at DESC LIMIT 2000`,
    [repId ?? null],
  );
  return r.rows.map((x) => {
    const row = {
      id: x.id, rep_id: x.rep_id, rep_name: x.rep_name, audience: x.audience ?? null, full_name: x.full_name ?? null, company_name: x.company_name ?? null,
      title: x.title ?? null, email: x.email ?? null, phone_e164: x.phone_e164 ?? null, source: x.source, added_at: iso(x.created_at)!,
      emailed: iso(x.emailed), opened: iso(x.opened), clicked: iso(x.clicked_at), replied: iso(x.replied_at), call: iso(x.call_at),
      intake_opened: iso(x.intake_opened), intake_sent: iso(x.intake_sent), on_register: !!x.registered_at, registered_at: iso(x.registered_at),
      credited_to_rep: !!x.register_rep && x.register_rep === x.rep_id, stage: "",
      rep_stage: x.rep_stage ?? null, rep_stage_label: repStageLabel(x.rep_stage), rep_stage_at: iso(x.rep_stage_at),
    };
    row.stage = row.rep_stage_label && repStageRank(row.rep_stage) >= 0 && !row.intake_sent && !row.intake_opened ? row.rep_stage_label // BI_SERVER_REP_STAGES_v1
      : row.rep_stage === "not_interested" ? "Not interested"
      : row.intake_sent ? "Intake sent" : row.intake_opened ? "Intake opened" : row.call ? "Call or meeting" : row.replied ? "Replied"
      : row.clicked ? "Clicked" : row.opened ? "Opened" : row.emailed ? "Emailed" : "Added";
    return row;
  });
}
