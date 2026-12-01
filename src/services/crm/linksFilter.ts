// BI_SERVER_LINKS_FILTER_v1 (Todd 2026-12-01, HubSpot parity; the BI copy of BF-Server's linksFilter) - "records without
// associations": contacts with no company, companies with no people, and either with no applications or no activity.
//   contacts:  ?links=no_company | no_deals | no_activity
//   companies: ?links=no_people  | no_deals | no_activity
export const CONTACT_LINK_FILTERS: ReadonlySet<string> = new Set(["no_company", "no_deals", "no_activity"]);
export const COMPANY_LINK_FILTERS: ReadonlySet<string> = new Set(["no_people", "no_deals", "no_activity"]);

/** A WHERE condition for the filter, or null for no / unknown filter. `a` is the list's table alias (or table name). */
export function linksFilterSql(entity: "contact" | "company", raw: unknown, a: string): string | null {
  const v = String(raw ?? "").trim().toLowerCase();
  if (entity === "contact") {
    if (!CONTACT_LINK_FILTERS.has(v)) return null;
    if (v === "no_company") return `${a}.company_id IS NULL`;
    if (v === "no_deals") return `NOT EXISTS (SELECT 1 FROM bi_applications ap WHERE ap.primary_contact_id = ${a}.id)`;
    return `NOT EXISTS (SELECT 1 FROM bi_contact_activity x WHERE x.contact_id = ${a}.id)
            AND NOT EXISTS (SELECT 1 FROM bi_activity y WHERE y.contact_id = ${a}.id)`;
  }
  if (!COMPANY_LINK_FILTERS.has(v)) return null;
  if (v === "no_people") return `NOT EXISTS (SELECT 1 FROM bi_contacts p WHERE p.company_id = ${a}.id)`;
  if (v === "no_deals") return `NOT EXISTS (SELECT 1 FROM bi_applications ap WHERE ap.company_id = ${a}.id)`;
  return `NOT EXISTS (SELECT 1 FROM bi_contacts p JOIN bi_contact_activity x ON x.contact_id = p.id WHERE p.company_id = ${a}.id)`;
}
