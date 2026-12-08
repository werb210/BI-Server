// BI_SERVER_LENDER_QUICK_FORM_v1 (Todd 2026-12-08) - a lender's application in the same questions as the public
// "Get Started" application (form "pgi_quick_v1"), from the lender portal form or the lender API.
// The lender is the signed-in lender (its company name is the lender on the file); the guarantor's mobile number
// comes with the answers. The file then follows the existing lender path: the guarantor confirms it themselves
// before it goes further (lenderCarrierSubmit), and demo lenders and demo sessions take the stub path.
import crypto from "node:crypto";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { generatePublicId } from "../util/publicId";
import { checkQuickAnswers, QUICK_FORM_ID } from "../lib/validation/quickAnswers";
import { notifyStaff } from "./staffNotifyService";

export function isQuickLenderBody(body: unknown): boolean {
  return !!body && typeof body === "object" && (body as any).form === QUICK_FORM_ID;
}

export type QuickLenderResult = { status: number; body: Record<string, unknown> };

export async function createQuickLenderApplication(input: { lenderId: string; lenderUserId: string | null; demoClaim: boolean; body: any }): Promise<QuickLenderResult> {
  let lenderCompanyName: string | null = null;
  let lenderIsDemo = input.demoClaim;
  try {
    const lr = await pool.query(`SELECT company_name, is_demo FROM bi_lenders WHERE id = $1 LIMIT 1`, [input.lenderId]);
    lenderCompanyName = (lr.rows[0]?.company_name as string | undefined) || null;
    lenderIsDemo = lr.rows[0]?.is_demo === true || input.demoClaim;
  } catch (err) {
    logger.warn({ err, lenderId: input.lenderId }, "lender_quick_lender_lookup_failed");
  }

  const checked = checkQuickAnswers(input.body, { mode: "lender", lenderName: lenderCompanyName });
  if (checked.issues.length || !checked.answers) return { status: 400, body: { error: "validation_failed", issues: checked.issues } };
  if (checked.quebec) return { status: 400, body: { error: "quebec_not_available", message: "Not available to Quebec businesses." } };
  const a = checked.answers;

  const id = crypto.randomUUID();
  const code = generatePublicId();
  const coreInputs = {
    country: a.country, naics: a.naics_code, naics_code: a.naics_code, business_start_date: `${a.revenue_start}-01`,
    formation_date: `${a.revenue_start}-01`, loan_amount: a.loan_amount, pgi_limit: a.pgi_limit, guarantee_amount: a.guarantee_amount,
    use_of_proceeds: a.loan_purpose, loan_type: a.loan_type, rate_type: a.rate_type,
  };
  await pool.query(
    `INSERT INTO bi_applications
       (id, public_id, application_code, entity_type, source, source_type, created_by_actor,
        lender_id, created_by_lender_id, created_by_lender_user_id, lender_name, is_demo,
        country, naics_code, formation_date, loan_amount, pgi_limit,
        company_name, business_name, business_address, business_number, loan_purpose,
        has_other_guarantors, has_co_guarantors, guarantor_name, guarantor_email, guarantor_phone,
        core_inputs, consents, data, created_at, updated_at)
     VALUES ($1, $2, $2, 'applicant', 'lender', 'lender', 'lender',
             $3, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             $12, $12, $13, $14, $15,
             $16, $16, $17, $18, $19,
             $20::jsonb, $21::jsonb, $22::jsonb, NOW(), NOW())`,
    [id, code, input.lenderId, input.lenderUserId, lenderCompanyName, lenderIsDemo,
     a.country, a.naics_code, `${a.revenue_start}-01`, a.loan_amount, a.pgi_limit,
     a.company_name, a.business_address, a.business_number, a.loan_purpose,
     a.other_guarantors, a.guarantor_name, a.guarantor_email, a.guarantor_phone,
     JSON.stringify(coreInputs), JSON.stringify({ source: "lender_attestation" }), JSON.stringify({ quick_apply: a, form: QUICK_FORM_ID })],
  );

  const formData = { ...coreInputs, quick_apply: a };
  const rowSnapshot = {
    id, public_id: code, guarantor_name: a.guarantor_name, guarantor_email: a.guarantor_email, business_name: a.company_name,
    lender_name: lenderCompanyName ?? undefined, country: a.country, naics_code: a.naics_code, formation_date: `${a.revenue_start}-01`,
    loan_amount: a.loan_amount, pgi_limit: a.pgi_limit, q7_email: a.guarantor_email, q17_business_operating_address: a.business_address,
    form_data: formData, declarations: {},
  };
  const { submitLenderApplicationToCarrier } = await import("./lenderCarrierSubmit");
  const carrier = await submitLenderApplicationToCarrier({
    applicationId: id, publicId: code, isDemo: lenderIsDemo,
    guarantor_name: a.guarantor_name, guarantor_email: a.guarantor_email, business_name: a.company_name,
    lender_name: lenderCompanyName, rowSnapshot, formData, declarations: {},
  });
  void notifyStaff("new_application", `New BI lender app: ${a.company_name}`).catch((err) => { logger.warn({ err }, "lender_quick_notify_failed"); });
  return {
    status: 201,
    body: { ok: true, id, application_id: id, public_id: code, application_code: code, pgi_application_id: carrier.pgi_application_id, pgi_status: carrier.pgi_status, pgi_error: carrier.pgi_error },
  };
}
