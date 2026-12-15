import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type {
  PreparedLaunch,
  RuntimeInitializeInfo,
  RuntimeLaunchInput,
  WorkerRuntime,
} from "../../domain/runtime/types.js";
import type {
  CredentialKind,
  WorkerCapabilities,
  WorkerLaunchMetadata,
  WorkerLaunchOptions,
} from "../../domain/worker/types.js";
import { jsonClone } from "../../shared/json.js";

const execFileAsync = promisify(execFile);
const localRequire = createRequire(import.meta.url);

export const OPENCODE_EXPECTED_VERSION = "2.4.6";

export const defaultOpenCodeEnvPassthrough = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "XAI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "OPENROUTER_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "DEEPSEEK_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "OLLAMA_HOST",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
] as const;

const baseEnvKeys = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "TERM",
  "COLORTERM",
  "LANG",
  "SSH_AUTH_SOCK",
  "GIT_SSH_COMMAND",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "WINDIR",
] as const;

const launchOptionsSchema = z.strictObject({
  runtime: z.literal("opencode").optional(),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  agent: z.string().min(1).optional(),
  mode: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
  envPassthrough: z.array(z.string().min(1)).optional(),
  env: z.record(z.string(), z.union([z.string(), z.undefined()])).optional(),
  opencodeConfig: z.record(z.string(), z.unknown()).optional(),
  additionalDirectories: z.array(z.string().min(1)).optional(),
  clientServices: z.literal("minimal").optional(),
  nestedDelegation: z.enum(["disabled", "enabled"]).optional(),
  providerPolicy: z.enum(["opencode-go-only", "zen-api-only", "both"]).optional(),
});

export interface OpenCodeRuntimeOptions {
  expectedVersion?: string;
  resolvePackageJson?: (packageName: string) => string;
  platform?: NodeJS.Platform;
  arch?: string;
}

interface ResolvedExecutable {
  command: string;
  resolution: WorkerLaunchMetadata["commandResolution"];
  packageVersion?: string;
  packageName?: string;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function assertNonSecretOpenCodeConfig(config: Record<string, unknown> | undefined): void {
  if (!config) return;
  const forbidden = /api[-_]?key|secret|token|password|credential|authorization/i;
  const visit = (value: unknown, pathParts: string[]): string | undefined => {
    if (!value || typeof value !== "object") return undefined;
    if (Array.isArray(value)) {
      for (const [index, child] of value.entries()) {
        const nested = visit(child, [...pathParts, String(index)]);
        if (nested) return nested;
      }
      return undefined;
    }
    for (const [key, child] of Object.entries(value)) {
      const keyPath = [...pathParts, key].join(".");
      if (forbidden.test(key)) return keyPath;
      const nested = visit(child, [...pathParts, key]);
      if (nested) return nested;
    }
    return undefined;
  };
  const key = visit(config, []);
  if (key) {
    throw new Error(
      `OpenCode config key ${key} looks secret-bearing; provide credentials through the approved environment or OpenCode auth instead`,
    );
  }
}

export function defaultSupervisedOpenCodeConfig(nestedDelegation: "disabled" | "enabled") {
  return {
    $schema: "https://opencode.ai/config.json",
    update: "disable",
    default_agent: "pi-supervised",
    agents: {
      "pi-supervised": {
        mode: "primary",
        description: "Implementation worker supervised by Pi",
        system:
          "You are an implementation worker supervised by Pi. Stay inside the assigned workspace and task scope. Ask for permission before edits, shell commands, external directories, or network access. Do not create nested subagents. Report concrete changes and verification evidence when finished.",
        permissions: [
          { action: "read", resource: "*", effect: "allow" },
          { action: "edit", resource: "*", effect: "ask" },
          { action: "shell", resource: "*", effect: "ask" },
          { action: "external_directory", resource: "*", effect: "ask" },
          { action: "webfetch", resource: "*", effect: "ask" },
          { action: "websearch", resource: "*", effect: "ask" },
          {
            action: "subagent",
            resource: "*",
            effect: nestedDelegation === "enabled" ? "ask" : "deny",
          },
        ],
      },
    },
  } satisfies Record<string, unknown>;
}

export function deepMergeConfig(
  base: Record<string, unknown>,
  overlay: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!overlay) return jsonClone(base);
  const merge = (left: unknown, right: unknown): unknown => {
    if (Array.isArray(left) && Array.isArray(right)) return jsonClone(right);
    if (
      left &&
      right &&
      typeof left === "object" &&
      typeof right === "object" &&
      !Array.isArray(left) &&
      !Array.isArray(right)
    ) {
      const out: Record<string, unknown> = { ...(left as Record<string, unknown>) };
      for (const [key, value] of Object.entries(right)) out[key] = merge(out[key], value);
      return out;
    }
    return jsonClone(right);
  };
  return merge(base, overlay) as Record<string, unknown>;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function copyEnvironment(
  explicitEnv: Record<string, string | undefined>,
  extraPassthrough: readonly string[] = [],
): { env: Record<string, string | undefined>; passthrough: string[] } {
  const env: Record<string, string | undefined> = {};
  for (const key of baseEnvKeys) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const [key, value] of Object.entries(process.env)) {
    if ((key.startsWith("LC_") || key.startsWith("XDG_")) && value !== undefined) env[key] = value;
  }
  // The worker receives its own controlled config directory. An inherited one
  // would silently replace the generated supervision profile.
  delete env.OPENCODE_CONFIG_DIR;
  delete env.OPENCODE_TEST_HOME;
  const passthrough = unique([...defaultOpenCodeEnvPassthrough, ...extraPassthrough]);
  for (const key of passthrough) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const [key, value] of Object.entries(explicitEnv)) env[key] = value;
  delete env.OPENCODE_CONFIG_DIR;
  delete env.OPENCODE_TEST_HOME;
  return { env, passthrough };
}

function credentialKinds(env: Record<string, string | undefined>): CredentialKind[] {
  const kinds = new Set<CredentialKind>();
  const providerKeys = defaultOpenCodeEnvPassthrough.filter(
    (key) => key.endsWith("_API_KEY") || key.endsWith("_AUTH_TOKEN"),
  );
  if (providerKeys.some((key) => env[key])) kinds.add("provider_env");
  const opencodeState = path.join(os.homedir(), ".local", "state", "opencode");
  const opencodeData = path.join(os.homedir(), ".local", "share", "opencode");
  if (existsSync(opencodeState) || existsSync(opencodeData)) kinds.add("opencode_account");
  if (kinds.size === 0) kinds.add("unknown");
  return [...kinds];
}

function platformPackageNames(platform: NodeJS.Platform, arch: string): string[] {
  const osName = platform === "win32" ? "windows" : platform;
  const nodeArch = arch === "arm" ? "arm" : arch;
  const base = `@opencode/cli-${osName}-${nodeArch}`;
  if (platform === "linux" && nodeArch === "x64") {
    return [base, `${base}-baseline`, `${base}-musl`, `${base}-baseline-musl`];
  }
  if (platform === "linux") return [base, `${base}-musl`];
  if (nodeArch === "x64") return [base, `${base}-baseline`];
  return [base];
}

async function fileVersion(command: string): Promise<string | undefined> {
  try {
    const result = await execFileAsync(command, ["--version"], {
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 128 * 1024,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    return output.match(/opencode\s+v?(\d+\.\d+\.\d+)/i)?.[1];
  } catch {
    return undefined;
  }
}

export class OpenCodeRuntime implements WorkerRuntime {
  readonly id = "opencode" as const;
  readonly displayName = "OpenCode";
  readonly envPassthrough = defaultOpenCodeEnvPassthrough;
  readonly configOptionAliases = { model: ["model"], mode: ["mode", "agent"], effort: ["effort"] };
  private readonly expectedVersion: string;
  private readonly resolvePackageJson: (packageName: string) => string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;

  constructor(options: OpenCodeRuntimeOptions = {}) {
    this.expectedVersion = options.expectedVersion ?? OPENCODE_EXPECTED_VERSION;
    this.resolvePackageJson =
      options.resolvePackageJson ??
      ((packageName) => localRequire.resolve(`${packageName}/package.json`));
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
  }

  normalizeOptions(input: unknown): WorkerLaunchOptions {
    if (input === undefined || input === null) return { runtime: "opencode" };
    const parsed = launchOptionsSchema.safeParse(input);
    if (!parsed.success) {
      throw new Error(`invalid OpenCode worker launch options: ${parsed.error.issues[0]?.message}`);
    }
    const options = parsed.data as WorkerLaunchOptions;
    assertNonSecretOpenCodeConfig(options.opencodeConfig);
    if (options.agent && options.mode && options.agent !== options.mode) {
      throw new Error(
        `conflicting OpenCode agent values: agent=${options.agent}, mode=${options.mode}`,
      );
    }
    if (options.command && !path.isAbsolute(options.command)) {
      throw new Error("OpenCode executable override must be an operator-approved absolute path");
    }
    for (const directory of options.additionalDirectories ?? []) {
      if (!path.isAbsolute(directory)) {
        throw new Error(`additional OpenCode directory must be absolute: ${directory}`);
      }
    }
    return { ...jsonClone(options), runtime: "opencode" };
  }

  async prepareLaunch(input: RuntimeLaunchInput): Promise<PreparedLaunch> {
    const options = this.normalizeOptions(input.options);
    const explicitEnv = { ...input.env, ...options.env };
    const { env, passthrough } = copyEnvironment(explicitEnv, options.envPassthrough);
    const resolved = await this.resolveExecutable(options.command);
    const executableVersion = await fileVersion(resolved.command);
    if (executableVersion && executableVersion !== this.expectedVersion) {
      throw new Error(
        `OpenCode executable is version ${executableVersion}, expected ${this.expectedVersion}`,
      );
    }

    const runtimeDir = path.join(input.storeDirectory, "opencode", input.worker.workerId);
    const configDir = path.join(runtimeDir, "config");
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    await chmod(configDir, 0o700).catch(() => undefined);
    const nestedDelegation = options.nestedDelegation ?? "disabled";
    const config = deepMergeConfig(
      defaultSupervisedOpenCodeConfig(nestedDelegation),
      options.opencodeConfig,
    );
    const configPath = path.join(configDir, "opencode.json");
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await chmod(configPath, 0o600).catch(() => undefined);
    env.OPENCODE_CONFIG_DIR = configDir;

    const agent = options.agent ?? options.mode ?? "pi-supervised";
    const configFingerprint = createHash("sha256").update(stableJson(config)).digest("hex");
    const args = ["acp", ...(options.args ?? [])];
    const metadata: WorkerLaunchMetadata = {
      runtime: "opencode",
      command: resolved.command,
      args,
      commandResolution: resolved.resolution,
      agent,
      requestedModeAlias: options.mode,
      model: options.model,
      effort: options.effort,
      envPassthrough: passthrough,
      envKeys: Object.keys(explicitEnv).sort(),
      configKeys: Object.keys(options.opencodeConfig ?? {}).sort(),
      configDir,
      configPath,
      configFingerprint,
      executableVersion,
      expectedVersion: this.expectedVersion,
      wireProtocolVersion: 1,
      credentialKinds: credentialKinds(env),
      additionalDirectories: options.additionalDirectories,
      clientServices: "minimal",
      nestedDelegation,
      providerPolicy: options.providerPolicy ?? "opencode-go-only",
    };

    return {
      command: metadata.command,
      args: metadata.args,
      env,
      metadata,
      sessionMeta: {
        opencode: {
          supervisor: "pi-opencode-supervisor",
          workerId: input.worker.workerId,
        },
      },
    };
  }

  inferCapabilities(init: RuntimeInitializeInfo): Partial<WorkerCapabilities> {
    const session = init.agentCapabilities?.sessionCapabilities;
    const rootMeta = init._meta ?? {};
    const agentMeta =
      (init.agentCapabilities as { _meta?: Record<string, unknown> } | null | undefined)?._meta ??
      {};
    const steering = (rootMeta.steering as { supported?: unknown } | undefined)?.supported === true;
    return {
      resume: session?.resume ? "supported" : "unsupported",
      close: session?.close ? "supported" : "unsupported",
      load: init.agentCapabilities?.loadSession ? "supported" : "unsupported",
      list: session?.list ? "supported" : "unsupported",
      cancellation: "supported",
      steering: steering ? "supported" : "unverified",
      nestedSubagents:
        agentMeta["opencode/child-session-updates"] === true ? "supported" : "unverified",
      usageReporting: "unverified",
    };
  }

  private async resolveExecutable(explicit?: string): Promise<ResolvedExecutable> {
    if (explicit) return { command: explicit, resolution: "explicit" };

    let cliPackageJson: string | undefined;
    try {
      cliPackageJson = this.resolvePackageJson("@opencode/cli");
    } catch {
      cliPackageJson = undefined;
    }
    if (cliPackageJson) {
      const packageRoot = path.dirname(cliPackageJson);
      const packageInfo = JSON.parse(await readFile(cliPackageJson, "utf8")) as {
        version?: string;
        bin?: Record<string, string>;
      };
      if (packageInfo.version !== this.expectedVersion) {
        throw new Error(
          `@opencode/cli is version ${packageInfo.version}, expected ${this.expectedVersion}`,
        );
      }
      const binRelative = packageInfo.bin?.opencode ?? "bin/opencode.exe";
      const launcher = path.resolve(packageRoot, binRelative);
      if (existsSync(launcher) && (await fileVersion(launcher)) === this.expectedVersion) {
        return { command: launcher, resolution: "packaged", packageVersion: packageInfo.version };
      }

      const packageRequire = createRequire(cliPackageJson);
      for (const packageName of platformPackageNames(this.platform, this.arch)) {
        try {
          const nativePackageJson = packageRequire.resolve(`${packageName}/package.json`);
          const nativeInfo = JSON.parse(await readFile(nativePackageJson, "utf8")) as {
            version?: string;
          };
          if (nativeInfo.version !== this.expectedVersion) continue;
          const binaryName = this.platform === "win32" ? "opencode.exe" : "opencode";
          const binary = path.join(path.dirname(nativePackageJson), "bin", binaryName);
          if (existsSync(binary)) {
            return {
              command: binary,
              resolution: "native-package",
              packageVersion: nativeInfo.version,
              packageName,
            };
          }
        } catch {
          // Try the next platform variant, mirroring the upstream postinstall.
        }
      }
    }
    throw new Error(
      `could not resolve a working OpenCode ${this.expectedVersion} executable from @opencode/cli; install the package with its native optional dependency or provide an absolute executable override`,
    );
  }
}
