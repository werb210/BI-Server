// BI_SERVER_OFFICER_REF_LINKS_v1 (Todd 2026-12-24, feature 10) - a referral link and QR code per loan officer.
// The code is "lo" + 8 letters/digits (fits the website's ?ref= rule: 4-16 letters and digits). A borrower who applies
// through it is tagged to that officer and their lender, so the application shows in the officer's lender portal.
import { randomBytes } from "node:crypto";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const SITE = () => (process.env.BI_PUBLIC_SITE_URL || "https://www.boreal.insure").replace(/\/+$/, "");
export const isOfficerCode = (code: unknown) => typeof code === "string" && /^lo[a-z0-9]{8}$/.test(code.trim().toLowerCase());

export function newOfficerCode(): string {
  const b = randomBytes(8);
  return "lo" + Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join("");
}

/** The officer's code, made on first use. */
export async function officerRefLink(db: Db, loginContactId: string): Promise<{ code: string; url: string } | null> {
  const cur = await db.query(`SELECT ref_code FROM bi_lender_login_contacts WHERE id = $1::uuid AND is_active = true`, [loginContactId]);
  if (!cur.rows.length) return null;
  let code = cur.rows[0].ref_code as string | null;
  for (let i = 0; !code && i < 5; i += 1) {
    const r = await db.query(
      `UPDATE bi_lender_login_contacts SET ref_code = $2 WHERE id = $1::uuid AND ref_code IS NULL
         AND NOT EXISTS (SELECT 1 FROM bi_lender_login_contacts WHERE ref_code = $2) RETURNING ref_code`, [loginContactId, newOfficerCode()]);
    code = r.rows[0]?.ref_code ?? (await db.query(`SELECT ref_code FROM bi_lender_login_contacts WHERE id = $1::uuid`, [loginContactId])).rows[0]?.ref_code ?? null;
  }
  if (!code) return null;
  return { code, url: `${SITE()}/?ref=${code}` };
}

/** An application that came in through an officer's link: tag the officer and lender (only if no lender is set yet). */
export async function attributeOfficerRef(db: Db, applicationId: string, rawRef: unknown): Promise<boolean> {
  if (!isOfficerCode(rawRef)) return false;
  const r = await db.query(
    `WITH o AS (SELECT c.id, c.lender_id, l.company_name FROM bi_lender_login_contacts c JOIN bi_lenders l ON l.id = c.lender_id
                 WHERE c.ref_code = lower($2) AND c.is_active = true LIMIT 1)
     UPDATE bi_applications a SET lender_id = o.lender_id, created_by_lender_id = coalesce(a.created_by_lender_id, o.lender_id),
            created_by_lender_user_id = coalesce(a.created_by_lender_user_id, o.id), lender_name = coalesce(a.lender_name, o.company_name), updated_at = now()
       FROM o WHERE a.id = $1::uuid AND a.lender_id IS NULL RETURNING a.id`, [applicationId, String(rawRef).trim()]);
  return (r.rowCount ?? 0) > 0;
}
