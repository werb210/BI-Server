// BI_SERVER_LENDER_QUICK_FORM_v1 (Todd 2026-12-08) - the questions of PGI's short form, checked in one place for
// every way an application arrives: the public "Get Started" application (POST /applications/quick-apply), the
// lender portal form and the lender API (form "pgi_quick_v1"). Moved here from biPublicApplicationRoutes so the
// lender form and the public form cannot drift apart.
import { isSupportedCountry } from "../../services/regions";
import { normalizeE164 } from "../../util/phoneE164";

export const QUICK_FORM_ID = "pgi_quick_v1";
export const QUICK_LOAN_TYPES = new Set(["secured", "unsecured"]);
export const QUICK_MIN = 50_000, QUICK_LOAN_MAX = 5_000_000, QUICK_GUARANTEE_MAX = 1_000_000, QUICK_COVER_SHARE = 0.8;
export const QUICK_PURPOSES = new Set(["Working Capital", "Acquisition", "Expansion", "Equipment Purchase", "Real Estate", "Refinance", "Other"]);

export type QuickAnswers = {
  loan_amount: number; guarantee_amount: number; pgi_limit: number; loan_type: string; country: string;
  company_name: string; business_address: string; business_number: string | null; naics_code: string;
  naics_label: string | null; revenue_start: string; lender_name: string; loan_purpose: string;
  pg_signed: boolean; other_guarantors: boolean; rate_type: string; guarantor_name: string; guarantor_email: string;
  guarantor_phone: string | null;
};
export type QuickIssue = { field: string; message: string };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Checks the short-form answers. "applicant": the person applying names their lender; the phone is the verified one
 * passed in. "lender": the lender comes from the sign-in (passed in as lenderName) and the guarantor's mobile number
 * is part of the answers.
 */
export function checkQuickAnswers(b: any, opts: { mode: "applicant" | "lender"; verifiedPhone?: string | null; lenderName?: string | null }): { issues: QuickIssue[]; answers: QuickAnswers | null; quebec: boolean } {
  const issues: QuickIssue[] = [];
  const country = str(b?.country).toUpperCase();
  if (!isSupportedCountry(country)) issues.push({ field: "country", message: "choose USA or Canada" });
  const loan = Number(b?.loan_amount), guarantee = Number(b?.guarantee_amount);
  if (!Number.isFinite(loan) || loan < QUICK_MIN || loan > QUICK_LOAN_MAX) issues.push({ field: "loan_amount", message: "between $50,000 and $5,000,000" });
  if (!Number.isFinite(guarantee) || guarantee < QUICK_MIN || guarantee > QUICK_GUARANTEE_MAX) issues.push({ field: "guarantee_amount", message: "between $50,000 and $1,000,000" });
  else if (Number.isFinite(loan) && guarantee > loan) issues.push({ field: "guarantee_amount", message: "cannot be more than the loan" });
  const loanType = str(b?.loan_type).toLowerCase();
  if (!QUICK_LOAN_TYPES.has(loanType)) issues.push({ field: "loan_type", message: "choose secured or unsecured" });
  const company = str(b?.company_name);
  if (!company) issues.push({ field: "company_name", message: "required" });
  const address = str(b?.business_address);
  if (!address) issues.push({ field: "business_address", message: "required" });
  const naics = str(b?.naics_code);
  if (!/^\d{6}$/.test(naics)) issues.push({ field: "naics_code", message: "must be a 6-digit code" });
  const revenueStart = str(b?.revenue_start);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(revenueStart)) issues.push({ field: "revenue_start", message: "must be YYYY-MM" });
  const lender = opts.mode === "lender" ? str(opts.lenderName) || str(b?.lender_name) : str(b?.lender_name);
  if (opts.mode === "applicant" && !lender) issues.push({ field: "lender_name", message: "required" });
  const purpose = str(b?.loan_purpose);
  if (!QUICK_PURPOSES.has(purpose)) issues.push({ field: "loan_purpose", message: "choose a purpose" });
  for (const k of ["pg_signed", "other_guarantors"]) if (typeof b?.[k] !== "boolean") issues.push({ field: k, message: "answer yes or no" });
  const rateType = str(b?.rate_type).toLowerCase();
  if (rateType !== "fixed" && rateType !== "variable") issues.push({ field: "rate_type", message: "choose fixed or variable" });
  const name = str(b?.guarantor_name);
  if (!name) issues.push({ field: "guarantor_name", message: "required" });
  const email = str(b?.guarantor_email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) issues.push({ field: "guarantor_email", message: "enter a valid email" });
  let phone: string | null = opts.verifiedPhone ?? null;
  if (opts.mode === "lender") {
    phone = normalizeE164(str(b?.guarantor_phone));
    if (!phone) issues.push({ field: "guarantor_phone", message: "enter the guarantor's mobile number" });
  }
  const quebec = country === "CA" && /(^|[\s,])(QC|Qu[eé]bec)([\s,]|$)/i.test(address);
  if (issues.length) return { issues, answers: null, quebec };
  return {
    issues, quebec,
    answers: {
      loan_amount: loan, guarantee_amount: guarantee, pgi_limit: Math.round(guarantee * QUICK_COVER_SHARE), loan_type: loanType,
      country, company_name: company, business_address: address, business_number: str(b?.business_number) || null,
      naics_code: naics, naics_label: str(b?.naics_label) || null, revenue_start: revenueStart, lender_name: lender,
      loan_purpose: purpose, pg_signed: b.pg_signed, other_guarantors: b.other_guarantors, rate_type: rateType,
      guarantor_name: name, guarantor_email: email, guarantor_phone: phone,
    },
  };
}
