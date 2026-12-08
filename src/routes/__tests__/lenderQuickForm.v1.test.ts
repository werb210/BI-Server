// BI_SERVER_LENDER_QUICK_FORM_v1 - the lender portal form and the lender API take the "Get Started" questions
// (form "pgi_quick_v1"); the lender comes from the sign-in.
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { answerBySql, callsMatching } from "../../__tests__/helpers/answerBySql";

const h = vi.hoisted(() => ({ queryMock: vi.fn(), submit: vi.fn() }));
vi.mock("../../db", () => ({ pool: { query: (...a: unknown[]) => h.queryMock(...a) } }));
vi.mock("../../services/lenderCarrierSubmit", () => ({ submitLenderApplicationToCarrier: (...a: unknown[]) => h.submit(...a) }));
vi.mock("../../services/staffNotifyService", () => ({ notifyStaff: async () => undefined }));

import biLenderApplicationCreate from "../biLenderApplicationCreate";
import { signBiToken } from "../../platform/serviceTokens";
import { resetLenderActiveCache } from "../../services/lenderActiveCache";
import { checkQuickAnswers } from "../../lib/validation/quickAnswers";

const LENDER = "11111111-1111-4111-8111-111111111111";
function app() { const a = express(); a.use(express.json()); a.use(biLenderApplicationCreate); return a; }
const auth = () => `Bearer ${signBiToken({ kind: "lender", id: LENDER }, "1h", process.env.JWT_SECRET as string)}`;
const QUICK = {
  form: "pgi_quick_v1", loan_amount: 2_000_000, guarantee_amount: 1_000_000, loan_type: "secured", country: "US",
  company_name: "Lone Star Commercial Builders LLC", business_address: "789 Congress Avenue, Austin, TX 78701", business_number: "12-3456789",
  naics_code: "236220", revenue_start: "2019-03", loan_purpose: "Expansion", pg_signed: false, other_guarantors: false, rate_type: "fixed",
  guarantor_name: "Sarah Chen", guarantor_email: "sarah.chen@example.com", guarantor_phone: "+15125550142",
};
const post = (b: unknown) => request(app()).post("/api/v1/lender/applications").set("Authorization", auth()).send(b as object);

beforeEach(() => {
  resetLenderActiveCache();
  h.submit.mockReset();
  h.submit.mockResolvedValue({ pgi_application_id: null, pgi_status: "awaiting_guarantor_consent", pgi_error: null });
  h.queryMock.mockReset();
  h.queryMock.mockImplementation(answerBySql([
    [/FROM bi_lenders l\s+LEFT JOIN/, { rows: [{ lender_active: true, contact_active: null }] }],
    [/SELECT company_name, is_demo FROM bi_lenders/, { rows: [{ company_name: "Acme Bank", is_demo: false }] }],
    ["INSERT INTO bi_applications", { rows: [] }],
  ]));
});

describe("lender quick form", () => {
  it("creates the file with the signed-in lender's name and sends it down the guarantor-consent path", async () => {
    const r = await post(QUICK);
    expect(r.status).toBe(201);
    expect(r.body.application_code).toMatch(/\w+/);
    const ins = callsMatching(h.queryMock, "INSERT INTO bi_applications")[0]!;
    const params = ins[1] as unknown[];
    expect(params).toContain("Acme Bank");
    expect(params).toContain(800_000); // covered up to 80% of the $1,000,000 guarantee
    expect(params).toContain("+15125550142");
    expect(h.submit).toHaveBeenCalledWith(expect.objectContaining({ lender_name: "Acme Bank", isDemo: false, guarantor_email: "sarah.chen@example.com" }));
  });

  it("asks the same questions as Get Started and says which are missing", async () => {
    const r = await post({ form: "pgi_quick_v1" });
    expect(r.status).toBe(400);
    const fields = (r.body.issues as Array<{ field: string }>).map((i) => i.field);
    expect(fields).toEqual(expect.arrayContaining(["country", "loan_amount", "guarantee_amount", "loan_type", "company_name", "business_address", "naics_code", "revenue_start", "loan_purpose", "pg_signed", "other_guarantors", "rate_type", "guarantor_name", "guarantor_email", "guarantor_phone"]));
    expect(fields).not.toContain("lender_name");
  });

  it("refuses a Quebec business", async () => {
    const r = await post({ ...QUICK, country: "CA", business_address: "1 Rue Peel, Montréal, QC H3C 0A1" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("quebec_not_available");
  });

  it("the applicant form still needs the lender named; the lender form takes it from the sign-in", () => {
    const { phone: _p, ...noPhone } = { ...QUICK, phone: null };
    expect(checkQuickAnswers({ ...noPhone, lender_name: "" }, { mode: "applicant", verifiedPhone: "+15125550142" }).issues.map((i) => i.field)).toContain("lender_name");
    expect(checkQuickAnswers(QUICK, { mode: "lender", lenderName: "Acme Bank" }).answers?.lender_name).toBe("Acme Bank");
  });
});
