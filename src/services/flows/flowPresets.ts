// BI_SERVER_EMAIL_FLOWS_v1 - the starting wording for each flow. Staff can change every email before a flow starts.
// Merge fields: {{first_name}}, {{company}}, {{link}} (the page for this audience), {{booking_link}} (the team calendar).
import type { FlowKey } from "./flowEngine";

export type FlowEmail = { subject: string; body: string };
export type FlowPreset = {
  key: string; name: string; audience: "lender" | "broker"; market: "US" | "CA";
  link_url: string; booking_url: string; emails: Record<FlowKey, FlowEmail>;
};

const TEAM_BOOKING = "https://www.boreal.financial/book-pgi";
const p = (...lines: string[]) => lines.map((l) => (l.startsWith("<") ? l : `<p>${l}</p>`)).join("\n");
const a = (label: string, href = "{{link}}") => `<a href="${href}">${label}</a>`;
const hi = "Hi {{first_name}},";
const sign = "Andrew";

// BI_SERVER_PGI_COMPLIANCE_v1 (2026-11-19) - rewritten after PGI Canada Ltd.'s written notice. Introductions only, the
// one authorized Canadian rate line, nothing else about the program. Lenders are only asked to make borrowers aware;
// the policy is never tied to the credit decision. No eligibility rules, limits, shares, claims process, "pays the
// lender", asset protection, lender benefits, negotiating leverage or referral fees. Brand: Boreal Risk Management.
// BI_SERVER_PGICOVER_WORDING_v1 (Craig, 2026-12-03) - the program is PGicover in the text; the legal names (PGI Canada
// Ltd., PGI America Ltd.) appear only in the small print. No "marketing and technology partner" claim until an
// agreement is signed. The guarantee is capped "if a lender enforces the guarantee", not on insolvency. No mention of
// opens. Broker emails say Boreal helps brokers get set up.
type Mkt = { legal: string; live: boolean; rateLine: string; disclose: string };
const BRAND = "PGicover";
const CA_M: Mkt = {
  legal: "PGI Canada Ltd.", live: true, rateLine: "Rates start as low as 1.8% of the limit of insurance.",
  disclose: "Boreal Risk Management is a referral partner of PGicover and is not a licensed insurance broker. PGicover is offered by PGI Canada Ltd., the licensed broker, which sets the offer, program details and conditions. Not available to Quebec residents.",
};
const US_M: Mkt = {
  legal: "PGI America Ltd.", live: false, rateLine: "",
  // BI_SERVER_PGICOVER_WORDING_v1 (Todd 2026-12-03) - the shorter US small print until the agreement is signed; the
  // after-signing version is US_DISCLOSE_AFTER_AGREEMENT (not used until PGicover approves it and the agreement is signed).
  disclose: "PGicover is offered in the United States by PGI America Ltd., a licensed insurance broker. Boreal Risk Management makes introductions only and does not sell insurance. U.S. quotes open January 1, 2027.",
};
export const US_DISCLOSE_AFTER_AGREEMENT = "Boreal Risk Management is the marketing and technology partner of PGicover for U.S. lenders, banks and brokers. PGicover is offered by PGI America Ltd., a licensed insurance broker.";
const small = (t: string) => `<p style="font-size:12px;color:#64748b">${t}</p>`;
const WHAT = "Personal Guarantee Insurance covers a personal guarantee given to a recognised lender on a business loan, and can cap the owner's personal loss if a lender enforces the guarantee.";
const usAvail = (who: string) => `In the United States the program is run by ${BRAND}. Quotes open January 1, 2027 and policies can start from March 1, 2027. Boreal Risk Management helps ${who} get set up.`;
const caAvail = (m: Mkt) => `It is arranged and administered by ${BRAND}, the licensed broker. ${m.rateLine}`;

function lenderEmails(m: Mkt): Record<FlowKey, FlowEmail> {
  const avail = m.live ? caAvail(m) : usAvail("lenders and banks");
  const cta = m.live ? "Learn more" : "Sign up";
  return {
    e1: { subject: "An option your borrowers may not know about", body: p(hi,
      "Business owners who sign a personal guarantee on a loan from {{company}} often do not know the guarantee can be insured.",
      WHAT, avail,
      "All we would ask of {{company}} is to let borrowers know the option exists. It is the borrower's choice and is never part of a credit decision.",
      a(cta), sign, small(m.disclose)) },
    n2: { subject: "Personal guarantees can be insured", body: p(hi,
      `One line: business owners can insure the personal guarantee they sign. ${m.live ? `${BRAND} arranges it.` : `In the US, ${BRAND} opens quotes on January 1, 2027, and we help lenders and banks get set up before then.`}`,
      a(cta), sign, small(m.disclose)) },
    n3: { subject: "Letting borrowers know", body: p(hi,
      "If a borrower asks whether a personal guarantee can be insured, the answer is yes. The lender's only part is to make borrowers aware the option exists; it is optional and separate from your credit decision.",
      a(cta), sign, small(m.disclose)) },
    n4: { subject: "Last note from me", body: p(hi,
      "I will stop here. If it is ever useful to point a borrower to Personal Guarantee Insurance, the link is below.",
      a(cta), sign, small(m.disclose)) },
    o1: { subject: "Where the details come from", body: p(hi,
      `A quick note on how it works. ${BRAND} sets the offer, the program details and the conditions, and handles every application, quote and policy.${m.live ? " We make introductions only." : " We help U.S. lenders and banks get set up."}`,
      a(cta), sign, small(m.disclose)) },
    o2: { subject: "What it is, in one paragraph", body: p(hi,
      `${WHAT} It does not prevent default, insolvency or lender enforcement, and it does not protect all of an owner's assets.`,
      a(cta), sign, small(m.disclose)) },
    c1: { subject: "Happy to talk", body: p(hi,
      "Thanks for taking a look. If a short call would help, pick a time below or reply with a good number.",
      a("Pick a time that suits you", "{{booking_link}}"), sign, small(m.disclose)) },
  };
}

function brokerEmails(m: Mkt): Record<FlowKey, FlowEmail> {
  const avail = m.live ? caAvail(m) : usAvail("brokers");
  const cta = m.live ? "Learn more" : "Join the list";
  return {
    e1: { subject: "For clients asked to sign a personal guarantee", body: p(hi,
      "Many of your clients are asked to sign a personal guarantee, and most do not know it can be insured.",
      WHAT, avail,
      `You can let clients know the option exists. You never sell, quote or negotiate insurance: the details come from ${BRAND}. It is optional for the client and never a condition of a loan.`,
      a(cta), sign, small(m.disclose)) },
    n2: { subject: "Personal guarantees can be insured", body: p(hi,
      `Short version: your clients can insure the personal guarantee on a business loan. ${m.live ? `${BRAND} arranges it.` : `In the US, ${BRAND} opens quotes on January 1, 2027, and we help brokers get set up before then.`}`,
      a(cta), sign, small(m.disclose)) },
    n3: { subject: "Something most owners have not heard of", body: p(hi,
      `Most business owners do not know a personal guarantee can be insured. You can be the one who tells them the option exists, and point them to ${BRAND} for the details.`,
      a(cta), sign, small(m.disclose)) },
    n4: { subject: "Last note from me", body: p(hi,
      "I will leave it here. If a client ever asks whether a personal guarantee can be insured, the link is below.",
      a(cta), sign, small(m.disclose)) },
    o1: { subject: "Where the details come from", body: p(hi,
      `A quick note on how it works. ${BRAND} sets the offer, the program details and the conditions, and handles every application, quote and policy. Your part is simply to let clients know the option exists.`,
      a(cta), sign, small(m.disclose)) },
    o2: { subject: "What it is, in one paragraph", body: p(hi,
      `${WHAT} It does not prevent default, insolvency or lender enforcement, and it does not protect all of an owner's assets.`,
      a(cta), sign, small(m.disclose)) },
    c1: { subject: "Happy to talk", body: p(hi,
      "Thanks for taking a look. If a short call would help, pick a time below or reply with a good number.",
      a("Pick a time that suits you", "{{booking_link}}"), sign, small(m.disclose)) },
  };
}

// BI_SERVER_OWN_APPLICATION_v1 (2026-11-20) - Todd: links go to our own site and application, never to PGI's site.
const PGI_LINK = "https://www.boreal.insure";
// BI_SERVER_US_LENDER_LINK_HOW_v1 (Todd 2026-11-30), BI_SERVER_PGICOVER_WORDING_v1 (Todd 2026-12-03) - US banks and lenders
// land on the short lender sign-up; US brokers on the broker list sign-up.
export const FLOW_PRESETS: FlowPreset[] = [
  { key: "lender_us", name: "Lenders - United States", audience: "lender", market: "US", link_url: "https://www.boreal.insure/us-lender-signup", booking_url: TEAM_BOOKING, emails: lenderEmails(US_M) },
  { key: "lender_ca", name: "Lenders - Canada", audience: "lender", market: "CA", link_url: PGI_LINK, booking_url: TEAM_BOOKING, emails: lenderEmails(CA_M) },
  { key: "broker_ca", name: "Brokers - Canada", audience: "broker", market: "CA", link_url: PGI_LINK, booking_url: TEAM_BOOKING, emails: brokerEmails(CA_M) },
  { key: "broker_us", name: "Brokers - United States", audience: "broker", market: "US", link_url: "https://www.boreal.insure/us-broker-list", booking_url: TEAM_BOOKING, emails: brokerEmails(US_M) },
];
export const presetByKey = (key: unknown): FlowPreset | null => FLOW_PRESETS.find((x) => x.key === String(key ?? "")) ?? null;
