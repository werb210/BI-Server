import { z } from "zod";
import { dedicatedServiceSecret, signServiceTokenForBf } from "../../platform/serviceTokens";
import { list, live } from "./policy";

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
  return (
    !!provider &&
    provider.account === account &&
    provider.capabilities.has(capability) &&
    list("PGI_LINKEDIN_GRANTS").includes(account + "@" + capability)
  );
}

export const enrichmentResult = z.strictObject({
  provider: z.string(),
  email: z.email().nullable(),
  verifiedBusiness: z.boolean(),
  costCents: z.int().nonnegative(),
});
export function configured(channel: "ads" | "enrich") {
  return (
    !!dedicatedServiceSecret() &&
    !!process.env.BF_SERVER_URL &&
    (channel === "ads" ? !!process.env.PGI_BF_AD_AUDIENCE : !!process.env.PGI_CONTRACTED_PROVIDER)
  );
}
export async function bfRequest(channel: "ads" | "enrich", jobId: string, contactId: string, maxCostCents?: number) {
  if (!live() || !configured(channel)) throw Error("integration_disabled");
  const url = new URL("/api/service/bi/pgi/v1/" + channel, process.env.BF_SERVER_URL);
  if (url.protocol !== "https:" || url.username || url.password) throw Error("invalid_service_url");
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      "X-Silo": "BI",
      "Idempotency-Key": jobId,
      Authorization: "Bearer " + signServiceTokenForBf({ scope: "bi:pgi:" + channel, silo: "BI" }, "60s"),
    },
    body: JSON.stringify({
      contactId,
      ...(channel === "ads"
        ? { audience: process.env.PGI_BF_AD_AUDIENCE }
        : { provider: process.env.PGI_CONTRACTED_PROVIDER, maxCostCents }),
    }),
  });
  if (!response.ok) throw Error("provider_failed");
  if (channel === "ads") return null;
  const result = enrichmentResult.parse(await response.json());
  if (result.provider !== process.env.PGI_CONTRACTED_PROVIDER || result.costCents > maxCostCents!)
    throw Error("provider_contract");
  return result;
}
