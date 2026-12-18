import { pgiMarketingHeld } from "../../lib/pgiMarketingHold";
import { workersEnabled } from "../../workers/workersSwitch";
import { digest, safePage } from "./events";
import type { Db } from "../pgiRegister/register";

export const enabled = () =>
  workersEnabled() &&
  process.env.PGI_ACQUISITION_ENABLED === "true" &&
  process.env.PGI_PAUSED !== "true" &&
  !pgiMarketingHeld();
export const live = () => enabled() && process.env.PGI_DRY_RUN === "false";
export const list = (name: string) =>
  (process.env[name] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export function templateHash(row: any) {
  return digest(JSON.stringify([row.emails, row.from_name, row.reply_to, row.link_url, row.booking_url]));
}
export function approvedFlow(row: any) {
  if (row.link_url && !safePage(row.link_url) && row.link_url !== "https://www.pgicover.com") return false;
  if (row.booking_url) {
    try {
      const url = new URL(row.booking_url);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        ![
          "www.boreal.financial",
          "boreal.financial",
          "outlook.office.com",
          "outlook.office365.com",
          "book.ms",
        ].includes(url.hostname)
      )
        return false;
    } catch {
      return false;
    }
  }
  return list("PGI_APPROVED_FLOWS").includes(row.flow_id + "@" + templateHash(row));
}
export function businessEmail(value: unknown) {
  return (
    typeof value === "string" &&
    /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(value) &&
    !/@(gmail|yahoo|hotmail|outlook|icloud|live|aol|protonmail)\./i.test(value)
  );
}

export const graphApproved = (id: string, graph: unknown) =>
  list("PGI_APPROVED_GRAPHS").includes(id + "@" + digest(JSON.stringify(graph)));

export const prospectSql = `SELECT c.id,c.company_id,c.email,c.email_status,
 CASE WHEN upper(trim(c.country)) IN ('UNITED STATES','UNITED STATES OF AMERICA','USA') THEN 'US'
      WHEN upper(trim(c.country))='CANADA' THEN 'CA' ELSE upper(trim(c.country)) END country,c.organization_name,c.full_name,c.linkedin_url,c.linkedin_sales_url,
 coalesce(c.outreach_owner_id,c.owner_user_id::text,k.user_id) owner_id,k.user_id connection_owner,
 c.marketing_consent_basis,c.marketing_consent_at,c.marketing_consent_expires_at,
 c.custom_fields->'pgi_consent' consent,o.rep_id,o.pgi_control,
 (EXISTS(SELECT FROM unnest(c.tags) t WHERE lower(trim(t)) ~ '^(lender|bank)') OR c.outreach_segment='lender')
 AND NOT EXISTS(SELECT FROM unnest(c.tags) t WHERE lower(trim(t)) LIKE 'broker%') lender,
 EXISTS(SELECT FROM bi_contacts d WHERE d.id<>c.id AND lower(trim(c.email)) IN (lower(trim(d.email)),lower(trim(d.secondary_email)))) ambiguous,
 EXISTS(SELECT FROM bi_pgi_enrichment h WHERE h.contact_id=c.id AND h.expires_at>now()) cached,
 EXISTS(SELECT FROM bi_flow_members m WHERE m.contact_id=c.id AND m.first_sent_at IS NOT NULL) reached,
 bi_pgi_blocked(c.id,'email',$1) email_block,bi_pgi_blocked(c.id,'linkedin',$1) linkedin_block,
 bi_pgi_blocked(c.id,'ads',$1) ads_block,bi_pgi_blocked(c.id,'enrich',$1) enrich_block
 FROM bi_contacts c LEFT JOIN bi_pgi_owners o ON o.company_id=c.company_id
 LEFT JOIN LATERAL (SELECT user_id FROM bi_li_connections WHERE contact_id=c.id ORDER BY imported_at,user_id LIMIT 1) k ON true`;

export function permitted(c: any, channel: string) {
  const country = String(c.country ?? "")
    .trim()
    .toUpperCase();
  return (
    !!c.company_id &&
    c.lender &&
    !c.ambiguous &&
    !c[channel + "_block"] &&
    list("PGI_JURISDICTIONS").includes(country) &&
    c.consent?.[channel] === true &&
    c.marketing_consent_basis === "express" &&
    c.marketing_consent_at &&
    new Date(c.marketing_consent_at) <= new Date() &&
    (!c.marketing_consent_expires_at || new Date(c.marketing_consent_expires_at) > new Date())
  );
}
export function emailReady(c: any) {
  return permitted(c, "email") && businessEmail(c.email) && c.email_status === "verified";
}
export async function managedAllowed(db: Db, row: any, to: string) {
  if (!live() || !approvedFlow(row)) return false;
  const c = (await db.query(prospectSql + " WHERE c.id=$2", [row.id, row.contact_id])).rows[0];
  return (
    c && emailReady(c) && c.email.toLowerCase() === to.toLowerCase() && row.email.toLowerCase() === to.toLowerCase()
  );
}
