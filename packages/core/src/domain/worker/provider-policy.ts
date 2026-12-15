/** Provider bucket that uses the OpenCode Go subscription instead of
 * pay-as-you-go Zen/API billing. This is the only provider id named by the
 * policy; model names are never hard-coded. */
export const SUBSCRIPTION_PROVIDER_ID = "opencode-go";

export const PROVIDER_POLICIES = ["opencode-go-only", "zen-api-only", "both"] as const;
export type ProviderPolicy = (typeof PROVIDER_POLICIES)[number];

/** Safe default: workers must not silently spend Zen/API credits. */
export const DEFAULT_PROVIDER_POLICY: ProviderPolicy = "opencode-go-only";

export function isProviderPolicy(value: unknown): value is ProviderPolicy {
  return typeof value === "string" && (PROVIDER_POLICIES as readonly string[]).includes(value);
}

export function parseProviderPolicy(value: unknown): ProviderPolicy {
  if (value === undefined) return DEFAULT_PROVIDER_POLICY;
  if (isProviderPolicy(value)) return value;
  throw new Error(
    `invalid provider policy ${JSON.stringify(value)}; expected one of: ${PROVIDER_POLICIES.join(", ")}`,
  );
}

/** Provider id of a `<provider>/<model>` identifier, or undefined when the
 * value is not a provider-qualified model id. */
export function modelProviderId(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return undefined;
  return model.slice(0, slash);
}

export function modelNameSuffix(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const slash = model.indexOf("/");
  if (slash < 0 || slash === model.length - 1) return undefined;
  return model.slice(slash + 1);
}

export function modelSatisfiesProviderPolicy(
  model: string | undefined,
  policy: ProviderPolicy,
): boolean {
  if (policy === "both") return true;
  const providerId = modelProviderId(model);
  if (providerId === undefined) return false;
  return policy === "opencode-go-only"
    ? providerId === SUBSCRIPTION_PROVIDER_ID
    : providerId !== SUBSCRIPTION_PROVIDER_ID;
}

/**
 * Pick a policy-compliant fallback from the models advertised by a live
 * session. Preference order is purely algorithmic:
 * 1. same model-name suffix under an allowed provider (e.g. only the
 *    provider segment changes),
 * 2. first advertised model in the allowed bucket.
 */
export function selectPolicyCompliantModel(
  currentValue: string | undefined,
  advertisedValues: readonly string[],
  policy: ProviderPolicy,
): string | undefined {
  if (policy === "both") return currentValue;
  const compliant = advertisedValues.filter((value) => modelSatisfiesProviderPolicy(value, policy));
  if (compliant.length === 0) return undefined;
  const suffix = modelNameSuffix(currentValue);
  if (suffix) {
    const sameSuffix = compliant.find((value) => modelNameSuffix(value) === suffix);
    if (sameSuffix) return sameSuffix;
  }
  return compliant[0];
}
