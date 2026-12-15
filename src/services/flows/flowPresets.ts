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
// BI_SERVER_CANADA_CODE_v1 (Todd + Craig 2026-12-15) - Canadian lenders and brokers sign up with PGicover using the code
// word "Boreal", so each one is credited to Boreal; the Canadian links go to PGicover's own site.
const CODE_LINE = "When you or your clients sign up with PGicover, enter the code <strong>Boreal</strong> so PGicover knows you came through us.";
const sign = "Andrew";

// BI_SERVER_PGI_COMPLIANCE_v1 (2026-11-19) - rewritten after PGI Canada Ltd.'s written notice. Introductions only:
// name the licensed broker (PGI Canada Ltd.; PGI America Ltd. for the US - BI_SERVER_US_PARTNER_v1 (2026-11-24): Boreal Risk
// Management is PGicover's US and Canada Business Development Partner; quotes Jan 1 2027, policies Mar 1 2027), the one authorized
// Canadian rate line, nothing else about the program. Lenders are only asked to make borrowers aware; the policy is
// never tied to the credit decision. No eligibility rules, limits, shares, insurer brand, claims process, "pays the
// lender", asset protection, lender benefits, negotiating leverage or referral fees. Brand: Boreal Risk Management.
type Mkt = { broker: string; live: boolean; rateLine: string; disclose: string };
const CA_M: Mkt = {
  broker: "PGI Canada Ltd.", live: true, rateLine: "Rates start as low as 1.8% of the limit of insurance.",
  disclose: "Boreal Risk Management is a referral partner of PGI Canada Ltd. and is not a licensed insurance broker. The offer, program details and conditions come from PGI Canada Ltd. Not available to Quebec residents.",
};
const small = (t: string) => `<p style="font-size:12px;color:#64748b">${t}</p>`;
const WHAT = "Personal Guarantee Insurance covers a personal guarantee given to a recognised lender on a business loan, and can cap the owner's personal loss if the business becomes insolvent.";

function lenderEmails(m: Mkt): Record<FlowKey, FlowEmail> {
  const avail = m.live ? `It is arranged and administered by ${m.broker}, a licensed insurance broker. ${m.rateLine}` : `In the United States the program is run by ${m.broker} Quotes open January 1, 2027 and policies can start from March 1, 2027. Boreal Risk Management is its US and Canada Business Development Partner and helps lenders and banks get set up.`;
  const cta = m.live ? "Learn more" : "See how it works";
  return {
    e1: { subject: "An option your borrowers may not know about", body: p(hi,
      "Business owners can borrow with greater confidence when their personal exposure has a ceiling.",
      "{{company}} can introduce Personal Guarantee Insurance from PGicover as an additional option for borrowers who provide personal guarantees.",
      avail,
      "The lender's credit decision and security arrangements do not change.",
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    n2: { subject: "Personal guarantees can be insured", body: p(hi,
      `One line: business owners can insure the personal guarantee they sign. ${m.live ? `${m.broker} arranges it.` : `In the US, ${m.broker} opens quotes on January 1, 2027, and we help lenders get set up before then.`}`,
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    n3: { subject: "Letting borrowers know", body: p(hi,
      "If a borrower asks whether a personal guarantee can be insured, the answer is yes. The lender's only part is to make borrowers aware the option exists; it is separate from your credit decision.",
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    n4: { subject: "Last note from me", body: p(hi,
      "I will stop here. If it is ever useful to point a borrower to Personal Guarantee Insurance, the link is below.",
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    o1: { subject: "Where the details come from", body: p(hi,
      `Thanks for opening my note. The offer, the program details and the conditions all come from ${m.broker}${m.live ? ", the licensed broker, not from us. We make introductions only." : " We are its US and Canada Business Development Partner, and we help you get set up."}`,
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    o2: { subject: "What it is, in one paragraph", body: p(hi,
      `${WHAT} It does not prevent default, insolvency or lender enforcement, and it does not protect all of an owner's assets.`,
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    c1: { subject: "Happy to talk", body: p(hi,
      "Thanks for taking a look. If a short call would help, pick a time below or reply with a good number.",
      a("Pick a time that suits you", "{{booking_link}}"), sign, small(m.disclose)) },
  };
}

function brokerEmails(m: Mkt): Record<FlowKey, FlowEmail> {
  const avail = m.live ? `It is arranged and administered by ${m.broker}, a licensed insurance broker. ${m.rateLine}` : `In the United States the program is run by ${m.broker} Quotes open January 1, 2027 and policies can start from March 1, 2027. Boreal Risk Management is its US and Canada Business Development Partner and helps lenders and banks get set up.`;
  const cta = m.live ? "Learn more" : "See how it works";
  return {
    e1: { subject: "For clients asked to sign a personal guarantee", body: p(hi,
      "Many of your clients are asked to sign a personal guarantee, and most do not know it can be insured.",
      WHAT, avail,
      "You can let clients know the option exists. You never sell, quote or negotiate insurance: the details come from PGI.",
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    n2: { subject: "Personal guarantees can be insured", body: p(hi,
      `Short version: your clients can insure the personal guarantee on a business loan. ${m.live ? `${m.broker} arranges it.` : `In the US, ${m.broker} opens quotes on January 1, 2027, and we help lenders get set up before then.`}`,
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    n3: { subject: "Something most owners have not heard of", body: p(hi,
      "Most business owners do not know a personal guarantee can be insured. You can be the one who tells them the option exists, and point them to PGI for the details.",
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    n4: { subject: "Last note from me", body: p(hi,
      "I will leave it here. If a client ever asks whether a personal guarantee can be insured, the link is below.",
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    o1: { subject: "Where the details come from", body: p(hi,
      `Thanks for opening my note. The offer, the program details and the conditions all come from ${m.broker}${m.live ? ", the licensed broker" : ""}, not from us or from you.`,
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    o2: { subject: "What it is, in one paragraph", body: p(hi,
      `${WHAT} It does not prevent default, insolvency or lender enforcement, and it does not protect all of an owner's assets.`,
      CODE_LINE, a(cta), sign, small(m.disclose)) },
    c1: { subject: "Happy to talk", body: p(hi,
      "Thanks for taking a look. If a short call would help, pick a time below or reply with a good number.",
      a("Pick a time that suits you", "{{booking_link}}"), sign, small(m.disclose)) },
  };
}

// BI_SERVER_US_FLOW_COPY_v2 (Todd 2026-12-10) - the Marketing and Distribution Agreement with PGI America Ltd. is signed.
// US wording now comes from PGI America Ltd.'s approved December 2026 lender materials (one-pager and lender review),
// which go out attached to the first email. Every email carries Boreal's role, PGI's disclaimer and "This offer is void
// where prohibited." (agreement 3.3). Boreal never quotes, advises, takes applications or handles policies (2.3, 9.11).
const US_DISCLOSE = "Boreal Risk Management works with PGicover to introduce the program to US lenders and brokers and support them through onboarding. Applications, underwriting and policies are handled by PGicover. Lenders and brokers are appointed directly by PGicover (PGI America Ltd.). Boreal Risk Management is not a licensed insurance producer and does not quote, sell, negotiate or bind insurance. PGicover is a brand of PGI America Ltd. For discussion only; not an offer of insurance. Cover is subject to the policy wording and underwriting. This offer is void where prohibited.";
const US_WHAT = "Personal Guarantee Insurance is a claims-made policy held by the business owner who signs the personal guarantee on a business loan. If the guarantee is called, it caps the owner's personal loss, subject to the policy terms.";
const US_NOT = "It does not pay the whole loan, and it does not prevent default or business failure. The owner still signs the guarantee, and the loan is unchanged.";
const US_WHEN = "PGicover runs the US program: quotes open January 1, 2027, and policies can start from March 1, 2027. Boreal Risk Management works with PGicover to bring the program to US lenders and brokers and support them through onboarding.";
const US_ATTACHED = "I have attached PGicover's one-page summary and its lender review.";
const usSmall = small(US_DISCLOSE);

export function usLenderEmails(): Record<FlowKey, FlowEmail> {
  const cta = "See how it works";
  return {
    e1: { subject: "An option your borrowers may not know about", body: p(hi,
      "Business owners who sign a personal guarantee on a loan from {{company}} often do not know the guarantee can be insured.",
      US_WHAT, US_WHEN,
      "The lender's part is to make the option known to borrowers. It is separate from your credit decision. The lender carries no insurance risk.",
      US_ATTACHED, a(cta), sign, usSmall) },
    n2: { subject: "Personal guarantees can be insured", body: p(hi,
      "One line: business owners can insure the personal guarantee they sign. PGicover opens US quotes on January 1, 2027, and we help lenders get set up before then.",
      a(cta), sign, usSmall) },
    n3: { subject: "Letting borrowers know", body: p(hi,
      "If a borrower asks whether a personal guarantee can be insured, the answer is yes. The lender's part is to make borrowers aware the option exists; it is separate from your credit decision.",
      a(cta), sign, usSmall) },
    n4: { subject: "Last note from me", body: p(hi,
      "I will stop here. If it is ever useful to point a borrower to Personal Guarantee Insurance, the link is below.",
      a(cta), sign, usSmall) },
    o1: { subject: "Where the details come from", body: p(hi,
      "Thanks for opening my note. Applications, underwriting and policies are handled by PGicover (PGI America Ltd.), which appoints its lender partners directly. We work with PGicover to bring the program to US lenders and support you through onboarding.",
      a(cta), sign, usSmall) },
    o2: { subject: "What it is, in one paragraph", body: p(hi,
      `${US_WHAT} ${US_NOT}`,
      "The lender may be named as an additional insured and can open a claim through a demand notice.",
      a(cta), sign, usSmall) },
    c1: { subject: "Happy to talk", body: p(hi,
      "Thanks for taking a look. If a short call would help, pick a time below or reply with a good number.",
      a("Pick a time that suits you", "{{booking_link}}"), sign, usSmall) },
  };
}

export function usBrokerEmails(): Record<FlowKey, FlowEmail> {
  const cta = "See how it works";
  return {
    e1: { subject: "For clients asked to sign a personal guarantee", body: p(hi,
      "Many of your clients are asked to sign a personal guarantee, and most do not know it can be insured.",
      US_WHAT, US_WHEN,
      "You can let clients know the option exists. You do not quote, advise on or recommend cover, or take applications: owners apply directly with PGicover.",
      US_ATTACHED, a(cta), sign, usSmall) },
    n2: { subject: "Personal guarantees can be insured", body: p(hi,
      "Short version: your clients can insure the personal guarantee on a business loan. PGicover opens US quotes on January 1, 2027, and we help brokers get set up before then.",
      a(cta), sign, usSmall) },
    n3: { subject: "Something most owners have not heard of", body: p(hi,
      "Most business owners do not know a personal guarantee can be insured. You can be the one who tells them the option exists; owners apply directly with PGicover.",
      a(cta), sign, usSmall) },
    n4: { subject: "Last note from me", body: p(hi,
      "I will leave it here. If a client ever asks whether a personal guarantee can be insured, the link is below.",
      a(cta), sign, usSmall) },
    o1: { subject: "Where the details come from", body: p(hi,
      "Thanks for opening my note. Applications, underwriting and policies are handled by PGicover (PGI America Ltd.), not by us or by you. PGicover appoints its broker partners directly, and we support you through onboarding.",
      a(cta), sign, usSmall) },
    o2: { subject: "What it is, in one paragraph", body: p(hi,
      `${US_WHAT} ${US_NOT}`,
      a(cta), sign, usSmall) },
    c1: { subject: "Happy to talk", body: p(hi,
      "Thanks for taking a look. If a short call would help, pick a time below or reply with a good number.",
      a("Pick a time that suits you", "{{booking_link}}"), sign, usSmall) },
  };
}

// BI_SERVER_OWN_APPLICATION_v1 (2026-11-20) - Todd: links go to our own site and application, never to PGI's site.
const PGI_LINK = "https://www.pgicover.com"; // BI_SERVER_CANADA_CODE_v1 - Canada goes to PGicover's site with the code
// BI_SERVER_US_LENDER_LINK_HOW_v1 (Todd 2026-11-30) - US bank and lender emails land on "How it works": /us-lenders#how.
export const FLOW_PRESETS: FlowPreset[] = [
  { key: "lender_us", name: "Lenders - United States", audience: "lender", market: "US", link_url: "https://www.boreal.insure/us-lenders#how", booking_url: TEAM_BOOKING, emails: usLenderEmails() },
  { key: "lender_ca", name: "Lenders - Canada", audience: "lender", market: "CA", link_url: PGI_LINK, booking_url: TEAM_BOOKING, emails: lenderEmails(CA_M) },
  { key: "broker_ca", name: "Brokers - Canada", audience: "broker", market: "CA", link_url: PGI_LINK, booking_url: TEAM_BOOKING, emails: brokerEmails(CA_M) },
  { key: "broker_us", name: "Brokers - United States", audience: "broker", market: "US", link_url: "https://www.boreal.insure/us-brokers", booking_url: TEAM_BOOKING, emails: usBrokerEmails() },
];
export const presetByKey = (key: unknown): FlowPreset | null => FLOW_PRESETS.find((x) => x.key === String(key ?? "")) ?? null;
