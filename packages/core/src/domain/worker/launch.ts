export type RuntimeId = "opencode" | (string & {});
export type CredentialKind = "opencode_account" | "provider_env" | "unknown";

import type { ProviderPolicy } from "./provider-policy.js";

export type { ProviderPolicy } from "./provider-policy.js";

/** User-facing launch options for an OpenCode worker. `env` may carry secrets
 * and is deliberately absent from launch metadata and the journal. */
export interface WorkerLaunchOptions {
  runtime?: RuntimeId;
  /** Operator-approved absolute executable override. Bare command names are not accepted. */
  command?: string;
  args?: string[];
  /** OpenCode primary agent/profile. This is not a permission-mode switch. */
  agent?: string;
  /** Compatibility alias for agent; conflicts are rejected. */
  mode?: string;
  /** Advertised provider/model identifier, for example `ollama-cloud/model`. */
  model?: string;
  /** Advertised model effort/variant. */
  effort?: string;
  providerPolicy?: ProviderPolicy;
  envPassthrough?: string[];
  env?: Record<string, string | undefined>;
  /** Non-secret OpenCode configuration overlay merged into the controlled worker config. */
  opencodeConfig?: Record<string, unknown>;
  additionalDirectories?: string[];
  clientServices?: "minimal";
  nestedDelegation?: "disabled" | "enabled";
}

export interface WorkerLaunchMetadata {
  runtime: RuntimeId;
  command: string;
  args: string[];
  commandResolution: "explicit" | "packaged" | "native-package";
  agent?: string;
  requestedModeAlias?: string;
  model?: string;
  effort?: string;
  providerPolicy: ProviderPolicy;
  envPassthrough: string[];
  envKeys: string[];
  configKeys: string[];
  configDir?: string;
  configPath?: string;
  configFingerprint?: string;
  executableVersion?: string;
  expectedVersion?: string;
  wireProtocolVersion: 1;
  credentialKinds: CredentialKind[];
  additionalDirectories?: string[];
  clientServices: "minimal";
  nestedDelegation: "disabled" | "enabled";
}
