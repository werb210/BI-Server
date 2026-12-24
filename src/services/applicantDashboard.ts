// BI_SERVER_APPLICANT_DASHBOARD_v1 (Todd 2026-12-23) - everything the Boreal Risk Management app shows a signed-in
// applicant on one screen: where the application is, the documents still needed (and why), the quote or policy, what
// is waiting to be signed and their own details. No chat and no Maya.
// Todd 2026-12-23: the app is for US applications only, and PGI only - a Canadian application is never shown here.
import { buildApplicantProgress } from "./biApplicantProgress";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** The documents the insurer asks for, in plain words, with the reason each one is needed. */
export const APPLICANT_DOCS: Array<{ type: string; label: string; why: string; youngOnly?: boolean }> = [
  { type: "loan_agreement", label: "Lender agreement or term sheet", why: "Shows the loan you are personally guaranteeing, so the insurer can match the cover to it." },
  { type: "profit_loss", label: "Profit and loss statement (last 12 months, by month)", why: "Shows the insurer how the business earns and spends money month to month." },
  { type: "balance_sheet", label: "Balance sheet (most recent month-end)", why: "Shows what the business owns and owes today." },
  { type: "ar_aging", label: "Accounts receivable aging (most recent)", why: "Shows who owes the business money and how long it has been owing." },
  { type: "ap_aging", label: "Accounts payable aging (most recent)", why: "Shows the bills the business owes and how current they are." },
  { type: "founder_cv", label: "Founder résumé or bio", why: "The business is under 3 years old, so the insurer looks at the experience of the person guaranteeing the loan.", youngOnly: true },
  { type: "financial_forecast", label: "Financial forecast", why: "The business is under 3 years old, so the insurer wants to see the plan for the next 12 to 24 months.", youngOnly: true },
];

/** Uploads are taken until the insurer has the file, and again when a document was sent back. */
export const UPLOAD_OPEN_STATUSES = ["created", "in_progress", "document_review", "docs_rejected", "information_required", "new_application"];

export function isYoungBusiness(startDate: unknown, now: Date = new Date()): boolean {
  const s = String(startDate ?? "").trim();
  if (!s) return false;
  const d = new Date(/^\d{4}-\d{2}$/.test(s) ? `${s}-01` : s);
  if (isNaN(d.getTime())) return false;
  const threeYears = new Date(now);
  threeYears.setFullYear(threeYears.getFullYear() - 3);
  return d > threeYears;
}

export type DocRow = { doc_type: string; original_filename: string | null; created_at: string | Date | null; review_status: string | null; rejection_reason: string | null };
export type DocItem = { type: string; label: string; why: string; status: "needed" | "received" | "accepted" | "sent_back"; reason: string | null; filename: string | null; uploadedAt: string | null };

export function documentList(rows: DocRow[], young: boolean): DocItem[] {
  const latest = new Map<string, DocRow>();
  for (const r of rows) {
    const t = String(r.doc_type ?? "");
    const prev = latest.get(t);
    if (!prev || new Date(String(r.created_at ?? 0)).getTime() > new Date(String(prev.created_at ?? 0)).getTime()) latest.set(t, r);
  }
  return APPLICANT_DOCS.filter((d) => !d.youngOnly || young || latest.has(d.type)).map((d) => {
    const r = latest.get(d.type);
    const review = String(r?.review_status ?? "").toLowerCase();
    const status: DocItem["status"] = !r ? "needed" : review === "accepted" ? "accepted" : review === "rejected" ? "sent_back" : "received";
    return {
      type: d.type, label: d.label, why: d.why, status,
      reason: status === "sent_back" ? (r?.rejection_reason?.trim() || "Please upload a clearer or more recent copy.") : null,
      filename: r?.original_filename ?? null,
      uploadedAt: r?.created_at ? new Date(r.created_at).toISOString() : null,
    };
  });
}

const num = (v: unknown) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));
const iso = (v: unknown) => { if (!v) return null; const d = new Date(String(v)); return isNaN(d.getTime()) ? null : d.toISOString(); };
const day = (v: unknown) => { const s = iso(v); return s ? s.slice(0, 10) : null; };

/** The applicant's applications, newest first (a phone can be on more than one). */
export async function myApplications(db: Db, phone: string) {
  const r = await db.query(
    `SELECT id::text, public_id, stage::text AS stage, status, updated_at, created_at,
            COALESCE(NULLIF(business_name, ''), NULLIF(company_name, ''), data->>'businessName') AS business_name
       FROM bi_applications
      WHERE (applicant_phone_e164 = $1 OR guarantor_phone = $1)
        AND COALESCE(status, '') <> 'cancelled'
        AND upper(COALESCE(country, 'US')) NOT IN ('CA', 'CAN', 'CANADA')
      ORDER BY created_at DESC LIMIT 10`, [phone]);
  return r.rows;
}

export async function applicantDashboard(db: Db, phone: string, publicId?: string | null) {
  const apps = await myApplications(db, phone);
  const chosen = (publicId ? apps.find((a) => a.public_id === publicId) : null) ?? apps[0];
  if (!chosen) return { application: null, applications: [] };

  const [appRow, docs, policy, signs, policyDocs] = await Promise.all([
    db.query(
      `SELECT a.id::text, a.public_id, a.stage::text AS stage, a.status, a.updated_at, a.country,
              COALESCE(NULLIF(a.business_name, ''), NULLIF(a.company_name, ''), a.data->>'businessName') AS business_name,
              a.business_address, a.business_website,
              COALESCE(NULLIF(trim(COALESCE(a.first_name, '') || ' ' || COALESCE(a.last_name, '')), ''), a.guarantor_name, a.data->>'applicantName') AS applicant_name,
              COALESCE(a.guarantor_email, a.data->>'email') AS email,
              COALESCE(a.applicant_phone_e164, a.guarantor_phone) AS phone,
              a.lender_name, a.loan_amount, a.coverage_amount, a.coverage_percentage, a.annual_premium,
              a.quote_valid_until, a.quote_expiry_at, a.policy_id, a.policy_start_date, a.policy_bound_at,
              COALESCE(a.data->>'business_start_date', a.form_data->>'business_start_date', a.data->>'formation_date', a.form_data->>'formation_date') AS business_start
         FROM bi_applications a WHERE a.id = $1::uuid`, [chosen.id]),
    db.query(
      `SELECT doc_type::text AS doc_type, original_filename, created_at, review_status, rejection_reason
         FROM bi_documents WHERE application_id = $1::uuid AND purged_at IS NULL`, [chosen.id]),
    db.query(
      `SELECT policy_id, status, effective_date, expiry_date, premium_amount
         FROM bi_policies WHERE application_id = $1::uuid ORDER BY created_at DESC LIMIT 1`, [chosen.id]),
    db.query(
      `SELECT id::text, title, status, created_at, signed_at
         FROM bi_applicant_sign_requests WHERE application_id = $1::uuid AND status <> 'cancelled'
        ORDER BY created_at DESC`, [chosen.id]),
    // BI_SERVER_POLICY_DOCS_v1 - the policy papers staff upload once the policy is issued.
    db.query(
      `SELECT id::text, original_filename, created_at FROM bi_documents
        WHERE application_id = $1::uuid AND doc_slot = 'policy' AND purged_at IS NULL ORDER BY created_at DESC`, [chosen.id]),
  ]);
  const a = appRow.rows[0];
  const p = policy.rows[0];
  const progress = buildApplicantProgress({ public_id: a.public_id, stage: a.stage, status: a.status, updated_at: a.updated_at });
  const status = String(a.status ?? "").toLowerCase();
  const uploadsOpen = UPLOAD_OPEN_STATUSES.includes(status) || String(a.stage ?? "") === "documents_pending";
  const documents = documentList(docs.rows as DocRow[], isYoungBusiness(a.business_start));
  const premium = num(p?.premium_amount) ?? num(a.annual_premium);
  const issued = !!(p?.policy_id || a.policy_id || a.policy_bound_at);

  return {
    applications: apps.map((x) => ({ publicId: x.public_id, businessName: x.business_name ?? null, createdAt: iso(x.created_at) })),
    application: { publicId: a.public_id, businessName: a.business_name ?? null, updatedAt: iso(a.updated_at) },
    progress,
    documents: { uploadsOpen, items: documents, outstanding: uploadsOpen ? documents.filter((d) => d.status === "needed" || d.status === "sent_back").length : 0 },
    quote: premium != null || num(a.coverage_amount) != null ? {
      loanAmount: num(a.loan_amount), coverageAmount: num(a.coverage_amount), coveragePercent: num(a.coverage_percentage),
      annualPremium: premium, validUntil: day(a.quote_valid_until ?? a.quote_expiry_at),
    } : null,
    policy: issued ? {
      policyNumber: p?.policy_id ?? a.policy_id ?? null, status: p?.status ?? "active",
      startDate: day(p?.effective_date ?? a.policy_start_date ?? a.policy_bound_at), renewalDate: day(p?.expiry_date),
      annualPremium: premium,
      documents: (policyDocs.rows ?? []).map((d: any) => ({ id: d.id, filename: d.original_filename ?? "Policy document", uploadedAt: iso(d.created_at) })),
    } : null,
    toSign: signs.rows.map((s) => ({ id: s.id, title: s.title, status: s.signed_at ? "signed" : s.status, createdAt: iso(s.created_at), signedAt: iso(s.signed_at) })),
    profile: {
      name: a.applicant_name ?? null, email: a.email ?? null, phone: a.phone ?? null,
      businessName: a.business_name ?? null, businessAddress: a.business_address ?? null, website: a.business_website ?? null,
      country: a.country ?? null, lender: a.lender_name ?? null,
    },
  };
}
