// BI_SERVER_PGI_KB_v1 (Todd 2026-12-17) - the US PGI knowledge base on boreal.insure/questions.
//   - Visitors read the approved answers and ask new questions (who they are is required; contact details optional).
//   - Every 20 minutes the new questions go to PGI America in one email (copying staff), numbered Q1, Q2 ...
//   - PGI America replies by email. BF-Server's reply catcher passes the reply here; the answers are split by number and
//     wait in Insurance > Marketing > Knowledge base until staff approve them.
//   - Approving publishes the answer, emails each asker who asked to hear back, and sends it to the field rep.
// Names of askers are never published.
import { randomBytes } from "node:crypto";

export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type Mail = (m: { to: string; cc?: string[]; subject: string; html: string; text: string; transactional: true; replyTo?: string }) => Promise<unknown>;

export const ROLES = ["lender", "bank", "broker", "business_owner", "other"] as const;
export const CATEGORIES = ["claims", "cost", "sba", "underwriting", "lenders", "other"] as const;
export const SITE = "https://www.boreal.insure";
const VOID = "This offer is void where prohibited.";
const TZ = "America/Regina"; // Alberta time; never America/Edmonton in server code
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const list = (v: unknown) => String(v ?? "").split(",").map((x) => x.trim()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
export const ROLE_LABEL: Record<string, string> = { lender: "a lender", bank: "a bank", broker: "a broker", business_owner: "a business owner", other: "a visitor" };

/** Guess a category from the words of a question, so the page can group it before anyone edits it. */
export function guessCategory(q: string): (typeof CATEGORIES)[number] {
  const t = q.toLowerCase();
  if (/\bsba\b|7\(a\)|504/.test(t)) return "sba";
  if (/claim|pay ?out|proceeds|demand|insolven|liquidat/.test(t)) return "claims";
  if (/cost|price|premium|rate|fee|cancel|refund/.test(t)) return "cost";
  if (/underwrit|exclusion|eligib|qualif|document|financials/.test(t)) return "underwriting";
  if (/lender|bank|referr|liabilit|occ\b|our role/.test(t)) return "lenders";
  return "other";
}

/** The published answers, newest first within each category. No names are ever returned. */
export async function publishedAnswers(db: Db) {
  const r = await db.query(
    `SELECT id::text, question, answer, category, approved_at FROM bi_kb_questions
      WHERE status = 'approved' AND published AND answer IS NOT NULL ORDER BY category, approved_at DESC`);
  return r.rows.map((x) => ({ id: x.id, question: x.question, answer: x.answer, category: x.category, answered_on: x.approved_at }));
}

export type AskInput = { question: string; role: string; name?: string | null; email?: string | null; firm?: string | null; notify?: boolean; ip?: string; userAgent?: string };
export function askProblems(a: AskInput): string[] {
  const p: string[] = [];
  const q = String(a.question ?? "").trim();
  if (q.length < 10) p.push("Please write your question in a full sentence.");
  if (q.length > 1500) p.push("Please keep your question under 1,500 characters.");
  if (!ROLES.includes(a.role as any)) p.push("Please choose who you are.");
  const e = String(a.email ?? "").trim();
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) p.push("That email address does not look right.");
  if (a.notify && !e) p.push("Add your email address so we can tell you when it is answered.");
  return p;
}

/** Save a visitor's question. With an email address the person is added to (or found in) the Insurance CRM. */
export async function ask(db: Db, a: AskInput): Promise<{ id: string; contactId: string | null }> {
  const email = String(a.email ?? "").trim().toLowerCase() || null;
  const name = String(a.name ?? "").trim().slice(0, 120) || null;
  const firm = String(a.firm ?? "").trim().slice(0, 160) || null;
  const question = String(a.question).trim();
  let contactId: string | null = null;
  if (email) {
    contactId = (await db.query(`SELECT id::text FROM bi_contacts WHERE lower(email) = $1 LIMIT 1`, [email])).rows[0]?.id ?? null;
    let companyId: string | null = null;
    if (firm) {
      companyId = (await db.query(`SELECT id::text FROM bi_companies WHERE lower(legal_name) = lower($1) OR lower(operating_name) = lower($1) LIMIT 1`, [firm])).rows[0]?.id ?? null;
      if (!companyId) companyId = (await db.query(`INSERT INTO bi_companies (legal_name) VALUES ($1) RETURNING id::text`, [firm])).rows[0]?.id ?? null;
    }
    const tags = ["kb_question", a.role];
    if (contactId) {
      await db.query(`UPDATE bi_contacts SET company_id = coalesce(company_id, $2), full_name = coalesce(nullif(full_name, ''), $3),
                        tags = ARRAY(SELECT DISTINCT unnest(coalesce(tags, '{}') || $4::text[])), updated_at = now() WHERE id = $1`,
        [contactId, companyId, name, tags]);
    } else {
      const parts = (name ?? "").split(/\s+/).filter(Boolean);
      contactId = (await db.query(
        `INSERT INTO bi_contacts (full_name, first_name, last_name, email, company_id, organization_name, tags, source_first)
         VALUES ($1, $2, $3, $4, $5, $6, $7::text[], 'kb_question') RETURNING id::text`,
        [name ?? email, parts[0] ?? null, parts.length > 1 ? parts.slice(1).join(" ") : null, email, companyId, firm, tags])).rows[0]?.id ?? null;
    }
  }
  const row = await db.query(
    `INSERT INTO bi_kb_questions (question, category, role, asker_name, asker_email, asker_firm, notify, contact_id, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text`,
    [question, guessCategory(question), a.role, name, email, firm, Boolean(a.notify && email), contactId,
      String(a.ip ?? "").slice(0, 80) || null, String(a.userAgent ?? "").slice(0, 300) || null]);
  const id = row.rows[0].id as string;
  if (contactId) {
    await db.query(
      `INSERT INTO bi_contact_activity (contact_id, actor_name, event_type, outcome, body, meta)
       VALUES ($1, 'boreal.insure', 'note', 'kb_question', $2, $3::jsonb)`,
      [contactId, `Asked a PGI question on boreal.insure/questions: ${question}`, JSON.stringify({ kb_question_id: id, notify: Boolean(a.notify) })]);
  }
  return { id, contactId };
}

export type Settings = { enabled: boolean; to_address: string | null; cc_address: string | null; reply_to: string | null; answers_to: string | null };
export async function settings(db: Db): Promise<Settings> {
  const r = await db.query(`SELECT enabled, to_address, cc_address, reply_to, answers_to FROM bi_kb_settings WHERE id = 1`);
  return r.rows[0] ?? { enabled: false, to_address: null, cc_address: null, reply_to: null, answers_to: null };
}
export async function saveSettings(db: Db, s: Settings, by: string | null): Promise<void> {
  await db.query(
    `INSERT INTO bi_kb_settings (id, enabled, to_address, cc_address, reply_to, answers_to, updated_by, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, to_address = EXCLUDED.to_address, cc_address = EXCLUDED.cc_address,
       reply_to = EXCLUDED.reply_to, answers_to = EXCLUDED.answers_to, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [s.enabled, s.to_address, s.cc_address, s.reply_to, s.answers_to, by]);
}

export const newCode = () => randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
export const subjectFor = (code: string, n: number) => `${n} new PGI question${n === 1 ? "" : "s"} from boreal.insure [PGI-Q ${code}]`;
export const CODE_RE = /\[PGI-Q ([0-9A-F]{6})\]/i;

/** The email PGI America gets: each question numbered, with who asked it (never their name). */
export function batchEmail(code: string, qs: Array<{ question: string; role: string | null; follow_up_note?: string | null }>) {
  const intro = "New questions from US visitors to boreal.insure/questions. Please reply to this email with your answers, keeping the numbers: write your answer under each Q1, Q2 ... line. Staff review each answer before it is published.";
  const items = qs.map((q, i) => ({
    n: i + 1,
    head: `Q${i + 1}: ${q.question}`,
    who: `(asked by ${ROLE_LABEL[q.role ?? "other"] ?? "a visitor"}${q.role === "business_owner" ? "; a borrower, so please answer it in general terms" : ""})`,
    note: q.follow_up_note ? `Follow-up from Boreal: ${q.follow_up_note}` : "",
  }));
  const text = [intro, "", ...items.flatMap((x) => [x.head, x.who, ...(x.note ? [x.note] : []), "A:", ""]), "Boreal Risk Management", VOID].join("\n");
  const html = `<p>${esc(intro)}</p>` + items.map((x) =>
    `<p><strong>${esc(x.head)}</strong><br/><span style="color:#6b7280">${esc(x.who)}</span>${x.note ? `<br/><em>${esc(x.note)}</em>` : ""}<br/>A:</p>`).join("")
    + `<p>Boreal Risk Management</p><p style="font-size:12px;color:#6b7280">${VOID}</p>`;
  return { subject: subjectFor(code, qs.length), text, html };
}

/** Every 20 minutes: if any questions are waiting, send them to PGI America in one email. */
export async function runBatch(db: Db, mail: Mail): Promise<{ sent: number }> {
  const s = await settings(db);
  if (!s.enabled || !s.to_address) return { sent: 0 };
  const waiting = (await db.query(
    `SELECT id::text, question, role, follow_up_note FROM bi_kb_questions WHERE status = 'new' ORDER BY created_at LIMIT 25`)).rows;
  if (!waiting.length) return { sent: 0 };
  const code = newCode();
  const cc = list(s.cc_address);
  const batch = await db.query(`INSERT INTO bi_kb_batches (code, to_address, cc_address, questions) VALUES ($1, $2, $3, $4) RETURNING id::text`,
    [code, s.to_address, s.cc_address, waiting.length]);
  const batchId = batch.rows[0].id as string;
  const m = batchEmail(code, waiting);
  await mail({ to: s.to_address, cc, subject: m.subject, html: m.html, text: m.text, transactional: true, replyTo: list(s.reply_to)[0] ?? cc[0] });
  for (let i = 0; i < waiting.length; i += 1) {
    await db.query(`UPDATE bi_kb_questions SET status = 'sent', batch_id = $2, batch_number = $3, updated_at = now() WHERE id = $1 AND status = 'new'`,
      [waiting[i].id, batchId, i + 1]);
  }
  return { sent: waiting.length };
}

/** The new part of a reply: everything above the quoted original. */
export function topOfReply(body: string): string {
  const lines = String(body ?? "").replace(/\r/g, "").split("\n");
  const stop = lines.findIndex((l) => /^\s*(From:\s|On .+wrote:\s*$|-{2,}\s*Original Message|_{6,}|>)/i.test(l));
  return (stop === -1 ? lines : lines.slice(0, stop)).join("\n").trim();
}

const MARKER = /^[\s*>]*(?:Q|A|Answer\s*)?(\d{1,2})\s*[:.)-]\s*/i;
/** Split text into { number: answer } at lines that start with Q3:, A3:, 3. and so on. */
export function splitNumbered(text: string, known: Map<number, string>): Map<number, string> {
  const out = new Map<number, string>();
  let cur: number | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (cur == null) return;
    let t = buf.join("\n").trim();
    const q = known.get(cur);
    if (q && t.toLowerCase().startsWith(q.toLowerCase())) t = t.slice(q.length);
    t = t.replace(/^\s*\(asked by [^)]*\)\s*/i, "").replace(/^\s*Follow-up from Boreal:.*$/im, "").replace(/^\s*A:\s*/i, "").trim();
    t = t.replace(/\n*\s*(Boreal Risk Management|This offer is void where prohibited\.?)[\s\S]*$/i, "").trim();
    if (t) out.set(cur, t);
  };
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const m = line.match(MARKER);
    const n = m ? Number(m[1]) : NaN;
    if (m && known.has(n)) { flush(); cur = n; buf = [line.slice(m[0].length)]; continue; }
    if (cur != null) buf.push(line.replace(/^>\s?/, ""));
  }
  flush();
  return out;
}

/** Read PGI America's reply into draft answers for review. Returns how many questions got an answer. */
export async function takeReply(db: Db, r: { subject: string; body: string; at: Date }): Promise<{ batch: string | null; answered: number }> {
  const code = String(r.subject ?? "").match(CODE_RE)?.[1]?.toUpperCase();
  if (!code) return { batch: null, answered: 0 };
  const batch = (await db.query(`SELECT id::text FROM bi_kb_batches WHERE code = $1`, [code])).rows[0];
  if (!batch) return { batch: null, answered: 0 };
  await db.query(`UPDATE bi_kb_batches SET raw_reply = $2, reply_at = $3 WHERE id = $1`, [batch.id, String(r.body ?? "").slice(0, 50000), r.at]);
  const qs = (await db.query(`SELECT id::text, question, batch_number FROM bi_kb_questions WHERE batch_id = $1 AND status IN ('sent', 'answered')`, [batch.id])).rows;
  const known = new Map<number, string>(qs.map((q) => [Number(q.batch_number), String(q.question)]));
  const top = topOfReply(r.body);
  let answers = splitNumbered(top, known);
  if (!answers.size) answers = splitNumbered(r.body, known); // answered inline, under the quoted questions
  if (!answers.size && top) {
    // Not numbered: one question takes the whole reply; several each get it, for staff to split when reviewing.
    for (const q of qs) answers.set(Number(q.batch_number), top);
  }
  let n = 0;
  for (const q of qs) {
    const a = answers.get(Number(q.batch_number));
    if (!a) continue;
    await db.query(`UPDATE bi_kb_questions SET status = 'answered', draft_answer = $2, answer_received_at = $3, updated_at = now() WHERE id = $1`, [q.id, a, r.at]);
    n += 1;
  }
  return { batch: code, answered: n };
}

/** Staff approve an answer: publish it, tell the asker (if they asked) and the field rep. */
export async function approve(db: Db, mail: Mail | null, id: string, by: string, edit: { question?: string; answer: string; category?: string; publish?: boolean }) {
  const answer = String(edit.answer ?? "").trim();
  if (answer.length < 2) throw Object.assign(new Error("answer_required"), { status: 400 });
  const category = CATEGORIES.includes(edit.category as any) ? edit.category : null;
  const r = await db.query(
    `UPDATE bi_kb_questions SET status = 'approved', answer = $2, question = coalesce(nullif($3, ''), question), category = coalesce($4, category),
            published = $5, approved_by = $6, approved_at = now(), updated_at = now()
      WHERE id = $1 RETURNING id::text, question, answer, role, notify, asker_email, asker_name, notified_at, contact_id::text`,
    [id, answer, String(edit.question ?? "").trim(), category, edit.publish !== false, by]);
  const q = r.rows[0];
  if (!q || !mail) return q ?? null;
  const link = `${SITE}/questions#q-${q.id}`;
  const body = (hello: string) => ({
    text: [hello, "", `Q: ${q.question}`, "", `A: ${q.answer}`, "", `All answers: ${SITE}/questions`, "", "Boreal Risk Management", VOID].join("\n"),
    html: `<p>${esc(hello)}</p><p><strong>Q: ${esc(q.question)}</strong></p><p>${esc(q.answer).replace(/\n/g, "<br/>")}</p>`
      + `<p><a href="${link}">See all answers on boreal.insure</a></p><p>Boreal Risk Management</p><p style="font-size:12px;color:#6b7280">${VOID}</p>`,
  });
  // A business owner hears from PGicover directly, not Boreal; everyone else who asked to hear back gets the answer.
  if (q.notify && q.asker_email && !q.notified_at && q.role !== "business_owner") {
    const b = body(`Hi${q.asker_name ? ` ${String(q.asker_name).split(/\s+/)[0]}` : ""}, your question about Personal Guarantee Insurance has been answered.`);
    await mail({ to: q.asker_email, subject: "Your PGI question has been answered", ...b, transactional: true });
    await db.query(`UPDATE bi_kb_questions SET notified_at = now() WHERE id = $1`, [q.id]);
    if (q.contact_id) {
      await db.query(`INSERT INTO bi_contact_activity (contact_id, actor_name, event_type, outcome, body, meta) VALUES ($1, 'boreal.insure', 'email', 'sent', $2, $3::jsonb)`,
        [q.contact_id, `Emailed the answer to their PGI question: ${q.question}`, JSON.stringify({ kb_question_id: q.id, direction: "outbound" })]);
    }
  }
  const rep = list((await settings(db)).answers_to);
  for (const to of rep) await mail({ to, subject: `New approved PGI answer: ${String(q.question).slice(0, 80)}`, ...body("A new PGI answer is approved and on boreal.insure/questions."), transactional: true });
  return q;
}

/** Staff send an answer back to PGI America with a note; it goes out again in the next email. */
export async function sendBack(db: Db, id: string, note: string) {
  await db.query(`UPDATE bi_kb_questions SET status = 'new', follow_up_note = $2, batch_id = NULL, batch_number = NULL, updated_at = now() WHERE id = $1 AND status IN ('sent', 'answered')`,
    [id, String(note ?? "").trim().slice(0, 1000) || null]);
}

export async function reviewList(db: Db) {
  const r = await db.query(
    `SELECT q.id::text, q.question, q.category, q.role, q.asker_name, q.asker_email, q.asker_firm, q.notify, q.contact_id::text, q.status,
            q.draft_answer, q.answer, q.published, q.follow_up_note, q.created_at, q.answer_received_at, q.approved_by, q.approved_at, q.source,
            b.code AS batch_code, b.sent_at AS batch_sent_at, b.raw_reply
       FROM bi_kb_questions q LEFT JOIN bi_kb_batches b ON b.id = q.batch_id
      ORDER BY CASE q.status WHEN 'answered' THEN 0 WHEN 'new' THEN 1 WHEN 'sent' THEN 2 WHEN 'approved' THEN 3 ELSE 4 END, q.created_at DESC
      LIMIT 500`);
  return r.rows;
}

export const tzDay = (v: string | Date) => new Date(v).toLocaleDateString("en-CA", { timeZone: TZ, year: "numeric", month: "short", day: "numeric" });
