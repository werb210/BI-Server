import { z } from "zod";
import { list } from "./policy";

// Optional capabilities. There is no LinkedIn login, browser automation or
// implied inbox access. Authorisation is per capability and BI account.
export type Capability = "invite" | "message" | "acceptance" | "reply" | "inbox";
export interface LinkedInProvider {
  account: string;
  capabilities: ReadonlySet<Capability>;
  submit(
    action: "invite" | "message",
    request: { contactId: string; templateId: string; idempotencyKey: string },
  ): Promise<void>;
}
export function canUse(provider: LinkedInProvider | undefined, account: string, capability: Capability) {
  // Personal execution is closed even if legacy grants remain configured.
  if (capability === "invite" || capability === "message") return false;
  return (
    !!provider &&
    provider.account === account &&
    provider.capabilities.has(capability) &&
    list("PGI_LINKEDIN_GRANTS").includes(account + "@" + capability)
  );
}

export const bfCapabilities = Object.freeze({
  personalLinkedIn: false,
  enrichment: false,
  contactAdvertising: false,
  advertising: "bf_staff_only",
  feed: "pgi/v1",
});

export const enrichmentResult = z.strictObject({
  provider: z.string(),
  email: z.email().nullable(),
  verifiedBusiness: z.boolean(),
  costCents: z.int().nonnegative(),
});

// For explicitly provided contracted adapters only. BF #3653 provides neither
// operation. No URL, grant or environment variable can activate one.
export type ProviderRequest = (
  channel: "ads" | "enrich",
  jobId: string,
  contactId: string,
  maxCostCents?: number,
) => Promise<z.infer<typeof enrichmentResult> | null>;
