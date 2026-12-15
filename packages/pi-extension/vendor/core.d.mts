import * as acp from "@agentclientprotocol/sdk";
import { ChildProcess } from "node:child_process";
export declare const workerStatuses: readonly ["queued", "starting", "running", "idle", "waiting_permission", "waiting_input", "completed", "failed", "cancelled", "disconnected"];
export type WorkerStatus = (typeof workerStatuses)[number];
export declare const activeWorkerStatuses: ReadonlySet<WorkerStatus>;
export declare const terminalWorkerStatuses: ReadonlySet<WorkerStatus>;
export type CapabilityState = "supported" | "unsupported" | "unverified";
export interface WorkerCapabilities {
  steering: CapabilityState;
  queuedSteering: CapabilityState;
  cancellation: CapabilityState;
  continueSession: CapabilityState;
  resume: CapabilityState;
  close: CapabilityState;
  load: CapabilityState;
  list: CapabilityState;
  questions: CapabilityState;
  permissionRequests: CapabilityState;
  nestedSubagents: CapabilityState;
  usageReporting: CapabilityState;
  configUpdates: CapabilityState;
}
export declare const unverifiedCapabilities: () => WorkerCapabilities;
export type WorkspaceType = "existing" | "git-worktree";
export interface WorkerWorkspace {
  type: WorkspaceType;
  path: string;
  repoRoot?: string;
  branch?: string;
  baseRef?: string;
  baseCommit?: string;
}
export interface WorkerErrorInfo {
  message: string;
  code?: string | number;
  retryable?: boolean;
  details?: unknown;
  at: string;
}
export interface WorkerResultInfo {
  stopReason?: string;
  text?: string;
  instructionId?: string;
  completedAt: string;
  partial?: boolean;
}
export interface WorkerArtifactRef {
  type: "file" | "diff" | "artifact" | "terminal" | "other";
  path?: string;
  label?: string;
  metadata?: unknown;
}
export interface WorkerUsageSummary {
  contextTokens?: number;
  contextWindow?: number;
  costAmount?: number;
  costCurrency?: string;
  scope?: "turn" | "session" | "descendants" | "unknown";
  updatedAt: string;
}
export type VerificationState = "not_started" | "pending" | "verified" | "failed" | "inconclusive";
export interface VerificationEvidence {
  type: "command" | "diff" | "file" | "manual" | "worker-report" | "other";
  label: string;
  status: "passed" | "failed" | "inconclusive" | "info";
  details?: unknown;
  at: string;
}
export interface WorkerVerification {
  state: VerificationState;
  summary?: string;
  evidence: VerificationEvidence[];
  startedAt?: string;
  completedAt?: string;
  updatedAt: string;
}
export declare const initialVerification: (at: string) => WorkerVerification;
export type InstructionDeliveryPolicy = "enqueue" | "interrupt-and-follow-up";
export type InstructionStatus = "queued" | "dispatching" | "completed" | "failed" | "cancelled" | "invalidated";
export interface WorkerInstruction {
  instructionId: string;
  workerId: string;
  runtimeId?: string;
  acpSessionId?: string;
  text: string;
  deliveryPolicy: InstructionDeliveryPolicy;
  status: InstructionStatus;
  createdAt: string;
  updatedAt: string;
  dispatchedAt?: string;
  completedAt?: string;
  stopReason?: string;
  resultText?: string;
  error?: {
    message: string;
    code?: string | number;
  };
  invalidationReason?: string;
}
export interface InstructionReceipt {
  instructionId: string;
  workerId: string;
  delivery: "queued" | "interrupt-requested";
  position: number;
  activeInstructionId?: string;
  queueDepth: number;
  message: string;
}
export type PendingRequestKind = "permission" | "elicitation";
export type PendingRequestState = "open" | "deciding" | "answered" | "cancelled" | "invalidated";
export interface PermissionOptionSummary {
  optionId: string;
  name: string;
  kind?: string;
}
export interface WorkerOperationSummary {
  title?: string;
  action?: string;
  toolName?: string;
  toolCallId?: string;
  command?: string;
  cwd?: string;
  paths: string[];
  resources: string[];
  rawInputKnown: boolean;
  materialScopeKnown: boolean;
  diffPreview?: unknown;
  unknownFields: string[];
}
export interface PendingWorkerRequest {
  requestId: string;
  workerId: string;
  runtimeId?: string;
  acpSessionId?: string;
  kind: PendingRequestKind;
  state: PendingRequestState;
  summary: string;
  createdAt: string;
  updatedAt: string;
  requestRevision: number;
  authorityRevision: number;
  toolCallId?: string;
  options?: PermissionOptionSummary[];
  operation?: WorkerOperationSummary;
  details: unknown;
  response?: unknown;
  invalidationReason?: string;
  nested?: boolean;
}
export interface WorkerDecisionAuthority {
  profileName: string;
  revision: number;
  allowPersistentApprovals: boolean;
  allowedActions: string[];
  deniedActions: string[];
  outsideAuthority: "operator" | "decline" | "cancel";
}
export interface DecisionValidation {
  allowed: boolean;
  reason?: string;
  persistent: boolean;
  operation?: WorkerOperationSummary;
}
/** Provider bucket that uses the OpenCode Go subscription instead of
 * pay-as-you-go Zen/API billing. This is the only provider id named by the
 * policy; model names are never hard-coded. */
export declare const SUBSCRIPTION_PROVIDER_ID = "opencode-go";
export declare const PROVIDER_POLICIES: readonly ["opencode-go-only", "zen-api-only", "both"];
export type ProviderPolicy = (typeof PROVIDER_POLICIES)[number];
/** Safe default: workers must not silently spend Zen/API credits. */
export declare const DEFAULT_PROVIDER_POLICY: ProviderPolicy;
export declare function isProviderPolicy(value: unknown): value is ProviderPolicy;
export declare function parseProviderPolicy(value: unknown): ProviderPolicy;
/** Provider id of a `<provider>/<model>` identifier, or undefined when the
 * value is not a provider-qualified model id. */
export declare function modelProviderId(model: string | undefined): string | undefined;
export declare function modelNameSuffix(model: string | undefined): string | undefined;
export declare function modelSatisfiesProviderPolicy(model: string | undefined, policy: ProviderPolicy): boolean;
/**
 * Pick a policy-compliant fallback from the models advertised by a live
 * session. Preference order is purely algorithmic:
 * 1. same model-name suffix under an allowed provider (e.g. only the
 *    provider segment changes),
 * 2. first advertised model in the allowed bucket.
 */
export declare function selectPolicyCompliantModel(currentValue: string | undefined, advertisedValues: readonly string[], policy: ProviderPolicy): string | undefined;
export type RuntimeId = "opencode" | (string & {});
export type CredentialKind = "opencode_account" | "provider_env" | "unknown";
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
export interface WorkerEffectiveConfig {
  agent?: string;
  model?: string;
  effort?: string;
  providerPolicy?: ProviderPolicy;
  configOptions?: unknown;
  updatedAt: string;
}
export interface WorkerRecord {
  workerId: string;
  runtimeId?: string;
  taskId: string;
  parentTaskId?: string;
  piSessionId?: string;
  acpSessionId?: string;
  traceId?: string;
  workerObservationId?: string;
  title?: string;
  prompt: string;
  workspace: WorkerWorkspace;
  status: WorkerStatus;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  eventSequence: number;
  pendingRequests: PendingWorkerRequest[];
  instructions: WorkerInstruction[];
  capabilities: WorkerCapabilities;
  launch: WorkerLaunchMetadata;
  effectiveConfig?: WorkerEffectiveConfig;
  result?: WorkerResultInfo;
  error?: WorkerErrorInfo;
  artifacts: WorkerArtifactRef[];
  usage?: WorkerUsageSummary;
  verification: WorkerVerification;
  metadata?: Record<string, unknown>;
}
export declare const workerEventTypes: readonly ["worker_registered", "worker_status_changed", "worker_patch", "worker_queued", "worker_started", "worker_idle", "worker_reopened", "acp_initialized", "acp_config_applied", "acp_config_update", "acp_session_started", "acp_update", "acp_prompt_finished", "acp_request_opened", "acp_request_closed", "approval_decision_intent", "approval_decision_dispatch", "instruction_queued", "instruction_dispatched", "instruction_completed", "instruction_failed", "instruction_cancelled", "instruction_invalidated", "worker_cancel_sent", "worker_completed", "worker_failed", "worker_cancelled", "worker_disconnected", "worker_reconciled", "worker_runtime_closed", "verification_started", "verification_completed"];
export type WorkerEventType = (typeof workerEventTypes)[number];
export interface WorkerEvent<Type extends WorkerEventType = WorkerEventType, Data = unknown> {
  eventId: string;
  workerId: string;
  sequence: number;
  timestamp: string;
  type: Type;
  data: Data;
}
export interface WorkerSnapshot {
  version: 1;
  generatedAt: string;
  workers: WorkerRecord[];
}
export interface AcpSessionStartedData {
  acpSessionId: string;
  modes?: unknown;
  configOptions?: unknown;
  response?: unknown;
}
export interface AcpInitializedData {
  response: unknown;
}
export interface AcpUpdateData {
  notification: unknown;
  update: unknown;
  truncated?: boolean;
}
export interface AcpPromptFinishedData {
  instructionId?: string;
  response: unknown;
}
export interface AcpRequestOpenedData {
  request: PendingWorkerRequest;
}
export interface AcpRequestClosedData {
  requestId: string;
  state: PendingRequestState;
  response?: unknown;
  invalidationReason?: string;
}
export interface InstructionEventData {
  instruction: WorkerInstruction;
}
export interface WorkerRegistrationInput {
  prompt: string;
  title?: string;
  taskId?: string;
  parentTaskId?: string;
  piSessionId?: string;
  workspace: WorkerWorkspace;
  launch: WorkerLaunchMetadata;
  metadata?: Record<string, unknown>;
}
export interface SpawnWorkerInput {
  prompt: string;
  title?: string;
  taskId?: string;
  parentTaskId?: string;
  piSessionId?: string;
  cwd?: string;
  repoRoot?: string;
  workspacePolicy?: WorkspaceType;
  baseRef?: string;
  launch?: WorkerLaunchOptions;
  metadata?: Record<string, unknown>;
}
export interface WorkerActivityPage {
  workerId: string;
  events: WorkerEvent[];
  latestSequence: number;
  truncated: boolean;
}
/** Protocol-neutral initialize facts needed by the runtime port. Infrastructure
 * may pass an ACP InitializeResponse because it structurally satisfies this
 * interface; the domain itself does not depend on the ACP SDK. */
export interface RuntimeInitializeInfo {
  protocolVersion?: number;
  agentCapabilities?: {
    loadSession?: boolean;
    sessionCapabilities?: {
      resume?: unknown;
      close?: unknown;
      list?: unknown;
    };
  } | null;
  agentInfo?: {
    name?: string;
    version?: string;
  } | null;
  _meta?: Record<string, unknown> | null;
}
export interface RuntimeLaunchInput {
  worker: WorkerRecord;
  storeDirectory: string;
  workspacePath: string;
  options: WorkerLaunchOptions;
  /** Explicit per-worker environment. Values may be secret and must never be
   * written to the journal or launch metadata. */
  env: Record<string, string | undefined>;
}
export interface PreparedLaunch {
  command: string;
  args: string[];
  env: Record<string, string | undefined>;
  metadata: WorkerLaunchMetadata;
  /** Runtime-specific `_meta` passed to ACP session/new. Must not contain secrets. */
  sessionMeta?: Record<string, unknown>;
}
export interface WorkerRuntime {
  readonly id: RuntimeId;
  readonly displayName: string;
  readonly envPassthrough: readonly string[];
  normalizeOptions(input: unknown): WorkerLaunchOptions;
  prepareLaunch(input: RuntimeLaunchInput): Promise<PreparedLaunch>;
  readonly configOptionAliases: {
    model: string[];
    mode: string[];
    effort: string[];
  };
  inferCapabilities?(init: RuntimeInitializeInfo): Partial<WorkerCapabilities>;
}
export declare class RuntimeRegistry {
  private readonly defaultRuntime;
  private readonly runtimes;
  constructor(runtimes?: WorkerRuntime[], defaultRuntime?: RuntimeId);
  register(runtime: WorkerRuntime): void;
  resolve(id: RuntimeId | undefined): WorkerRuntime;
  ids(): RuntimeId[];
}
export declare function jsonClone<T>(value: T): T;
export declare function errorInfo(error: unknown): {
  message: string;
  code?: string | number;
  details?: unknown;
};
export declare function isoNow(): string;
export declare function newId(prefix: string): string;
export declare function safeUrlHost(value: string | undefined): string | undefined;
export declare function byteLength(value: string): number;
/** Bound JSON-like values before they enter the local journal. */
export declare function capJsonValue(value: unknown, maxStringBytes?: number, depth?: number): unknown;
export declare function redactJsonValue(value: unknown, depth?: number): unknown;
export interface AcpProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  stderrLimitBytes?: number;
}
export interface AcpProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}
export declare class AcpProcess {
  readonly child: ChildProcess;
  readonly stream: acp.Stream;
  readonly exit: Promise<AcpProcessExit>;
  private stderrText;
  private stderrTruncated;
  private readonly stderrLimitBytes;
  private constructor();
  static spawn(options: AcpProcessOptions): AcpProcess;
  get pid(): number | undefined;
  get stderr(): {
    text: string;
    truncated: boolean;
  };
  dispose(timeoutMs?: number): Promise<void>;
  private kill;
  private captureStderr;
}
export interface AcpClientHandlers {
  onUpdate?: (notification: acp.SessionNotification) => void;
  onPermission?: (request: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>;
  onElicitation?: (request: acp.CreateElicitationRequest) => Promise<acp.CreateElicitationResponse>;
  onClosed?: () => void;
}
export type AcpClientTarget = {
  kind: "process";
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
} | {
  kind: "agent";
  agent: acp.AgentApp;
};
export interface AcpWorkerClientOptions {
  target: AcpClientTarget;
  handlers?: AcpClientHandlers;
  clientName?: string;
  clientVersion?: string;
  clientCapabilities?: acp.ClientCapabilities;
  initializeTimeoutMs?: number;
}
export declare function defaultClientCapabilities(): acp.ClientCapabilities;
export declare class AcpWorkerClient {
  readonly agentInfo?: acp.Implementation | null;
  private readonly connection;
  private readonly process?;
  private readonly cx;
  private initializeResponseValue?;
  private constructor();
  static connect(options: AcpWorkerClientOptions): AcpWorkerClient;
  get initializeResponse(): acp.InitializeResponse | undefined;
  get closed(): Promise<void>;
  get processExit(): Promise<AcpProcessExit> | undefined;
  get processId(): number | undefined;
  get stderr(): {
    text: string;
    truncated: boolean;
  } | undefined;
  initialize(options?: {
    timeoutMs?: number;
    capabilities?: acp.ClientCapabilities;
    clientName?: string;
    clientVersion?: string;
  }): Promise<acp.InitializeResponse>;
  newSession(request: acp.NewSessionRequest, timeoutMs?: number): Promise<acp.NewSessionResponse>;
  prompt(sessionId: string, text: string): Promise<acp.PromptResponse>;
  /** OpenCode's explicitly advertised interim steering extension. The default
   * supervisor path remains the serialized queue; this method exists so a
   * capability probe can validate the extension without guessing its shape. */
  steerInGeneration(sessionId: string, text: string): Promise<unknown>;
  cancel(sessionId: string): Promise<void>;
  setConfigOption(request: acp.SetSessionConfigOptionRequest, timeoutMs?: number): Promise<acp.SetSessionConfigOptionResponse>;
  setMode(request: acp.SetSessionModeRequest, timeoutMs?: number): Promise<acp.SetSessionModeResponse>;
  resumeSession(request: acp.ResumeSessionRequest, timeoutMs?: number): Promise<acp.ResumeSessionResponse>;
  loadSession(request: acp.LoadSessionRequest, timeoutMs?: number): Promise<acp.LoadSessionResponse>;
  closeSession(sessionId: string, timeoutMs?: number): Promise<acp.CloseSessionResponse>;
  listSessions(request?: acp.ListSessionsRequest, timeoutMs?: number): Promise<acp.ListSessionsResponse>;
  dispose(): Promise<void>;
  private requestWithTimeout;
}
export interface SimulatedAcpScenario {
  promptDelayMs?: number;
  chunks?: string[];
  requestPermission?: boolean;
  requestElicitation?: boolean;
  nestedPermission?: boolean;
  emitUsage?: boolean;
  neverFinish?: boolean;
  failMessage?: string;
  rejectConcurrentPrompts?: boolean;
  /** Advertised model values for the session config catalog (test fixtures). */
  models?: string[];
  /** Session-default model advertised as currentValue (test fixtures). */
  currentModel?: string;
}
export interface SimulatedAcpState {
  prompts: Array<{
    sessionId: string;
    text: string;
  }>;
  cancellations: string[];
  permissionRequests: acp.RequestPermissionRequest[];
  elicitationRequests: acp.CreateElicitationRequest[];
  sessions: Map<string, {
    cwd: string;
    closed: boolean;
    resumed: number;
  }>;
  configValues: Array<{
    sessionId: string;
    configId: string;
    value: unknown;
  }>;
  modeValues: Array<{
    sessionId: string;
    modeId: string;
  }>;
  concurrentPromptRejections: string[];
}
export interface SimulatedAcpAgent {
  app: acp.AgentApp;
  state: SimulatedAcpState;
}
export declare function createSimulatedAcpAgent(scenario?: SimulatedAcpScenario): SimulatedAcpAgent;
export interface WorkerStoreOptions {
  directory: string;
  maxEventsInMemoryPerWorker?: number;
  maxAcpUpdateStringBytes?: number;
  snapshotMinIntervalMs?: number;
  snapshotEventThreshold?: number;
  writerLock?: boolean;
}
export interface WorkerStoreLoadReport {
  directory: string;
  eventsRead: number;
  invalidLines: number;
  workers: number;
  writerLockPath?: string;
}
type EventListener$1 = (event: WorkerEvent) => void;
export declare class WorkerStore {
  readonly directory: string;
  readonly eventsPath: string;
  readonly snapshotPath: string;
  readonly writerLockPath: string;
  private readonly maxEventsInMemoryPerWorker;
  private readonly maxAcpUpdateStringBytes;
  private readonly snapshotMinIntervalMs;
  private readonly snapshotEventThreshold;
  private readonly useWriterLock;
  private workers;
  private events;
  private listeners;
  private queue;
  private initialized;
  private lastSnapshotError?;
  private lastSnapshotAt;
  private eventsSinceSnapshot;
  private lockHeld;
  constructor(options: WorkerStoreOptions);
  onEvent(listener: EventListener$1): () => void;
  get snapshotError(): string | undefined;
  init(): Promise<WorkerStoreLoadReport>;
  close(): Promise<void>;
  registerWorker(input: WorkerRegistrationInput): Promise<WorkerRecord>;
  getWorker(workerId: string): WorkerRecord | undefined;
  listWorkers(filter?: {
    status?: WorkerStatus | WorkerStatus[];
    activeOnly?: boolean;
  }): WorkerRecord[];
  getEvents(workerId: string, options?: {
    sinceSequence?: number;
    limit?: number;
  }): WorkerEvent[];
  patchWorker(workerId: string, patch: Partial<WorkerRecord>, data?: Record<string, unknown>): Promise<WorkerRecord>;
  setStatus(workerId: string, to: WorkerStatus, reason?: string): Promise<WorkerRecord>;
  openRequest(workerId: string, request: Omit<PendingWorkerRequest, "state" | "createdAt" | "updatedAt" | "requestRevision">): Promise<PendingWorkerRequest>;
  /** Atomically moves one open request into `deciding` and journals the intent
   * before any RPC resolver is invoked. This method is the race boundary for
   * decisions coming from the Pi model and the TUI. */
  beginRequestDecision(input: {
    workerId: string;
    requestId: string;
    runtimeId: string;
    acpSessionId?: string;
    authorityRevision: number;
    decision: unknown;
    source: "model" | "tui" | "reconcile" | "system";
  }): Promise<PendingWorkerRequest>;
  recordDecisionDispatch(input: {
    workerId: string;
    requestId: string;
    ok: boolean;
    transport: "acp";
    error?: unknown;
  }): Promise<void>;
  closeRequest(workerId: string, requestId: string, state: Exclude<PendingWorkerRequest["state"], "open" | "deciding">, response?: unknown, invalidationReason?: string): Promise<void>;
  recordEvent(workerId: string, type: WorkerEventType, data: unknown): Promise<void>;
  appendAcpUpdate(workerId: string, notification: unknown): Promise<void>;
  markDisconnected(workerId: string, reason: string): Promise<WorkerRecord>;
  invalidateInstruction(workerId: string, instructionId: string, reason: string): Promise<void>;
  updateVerification(workerId: string, verification: Omit<WorkerVerification, "updatedAt">): Promise<void>;
  private appendEventLocked;
  private rememberEvent;
  private applyEvent;
  private applyInstructionEvent;
  private requireWorker;
  private isWorkerRecord;
  private maybeWriteSnapshot;
  private writeSnapshot;
  private acquireWriterLock;
  private releaseWriterLock;
  private enqueue;
}
export interface GitWorktreeOptions {
  worktreeRoot?: string;
  branchPrefix?: string;
}
export interface PrepareWorktreeInput {
  workerId: string;
  repoRoot: string;
  baseRef?: string;
}
export declare class GitWorktreeManager {
  private readonly worktreeRoot?;
  private readonly branchPrefix;
  constructor(options?: GitWorktreeOptions);
  prepare(input: PrepareWorktreeInput): Promise<WorkerWorkspace>;
}
export declare const OPENCODE_EXPECTED_VERSION = "2.4.6";
export declare const defaultOpenCodeEnvPassthrough: readonly ["OPENAI_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "XAI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "OPENROUTER_API_KEY", "TOGETHER_API_KEY", "FIREWORKS_API_KEY", "DEEPSEEK_API_KEY", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "OLLAMA_HOST", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];
export interface OpenCodeRuntimeOptions {
  expectedVersion?: string;
  resolvePackageJson?: (packageName: string) => string;
  platform?: NodeJS.Platform;
  arch?: string;
}
export declare function assertNonSecretOpenCodeConfig(config: Record<string, unknown> | undefined): void;
export declare function defaultSupervisedOpenCodeConfig(nestedDelegation: "disabled" | "enabled"): {
  $schema: string;
  update: string;
  default_agent: string;
  agents: {
    "pi-supervised": {
      mode: string;
      description: string;
      system: string;
      permissions: {
        action: string;
        resource: string;
        effect: string;
      }[];
    };
  };
};
export declare function deepMergeConfig(base: Record<string, unknown>, overlay: Record<string, unknown> | undefined): Record<string, unknown>;
export declare class OpenCodeRuntime implements WorkerRuntime {
  readonly id: "opencode";
  readonly displayName = "OpenCode";
  readonly envPassthrough: readonly ["OPENAI_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "XAI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "OPENROUTER_API_KEY", "TOGETHER_API_KEY", "FIREWORKS_API_KEY", "DEEPSEEK_API_KEY", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "OLLAMA_HOST", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];
  readonly configOptionAliases: {
    model: string[];
    mode: string[];
    effort: string[];
  };
  private readonly expectedVersion;
  private readonly resolvePackageJson;
  private readonly platform;
  private readonly arch;
  constructor(options?: OpenCodeRuntimeOptions);
  normalizeOptions(input: unknown): WorkerLaunchOptions;
  prepareLaunch(input: RuntimeLaunchInput): Promise<PreparedLaunch>;
  inferCapabilities(init: RuntimeInitializeInfo): Partial<WorkerCapabilities>;
  private resolveExecutable;
}
export declare function createDefaultRuntimeRegistry(): RuntimeRegistry;
export interface LangfuseExporterConfig {
  enabled: boolean;
  host: string;
  publicKey: string;
  secretKey: string;
  exportPayloads: boolean;
  maxQueuedEvents?: number;
  flushIntervalMs?: number;
}
export interface LangfuseExporterStats {
  enabled: boolean;
  queued: number;
  sent: number;
  dropped: number;
  failed: number;
  lastError?: string;
  lastFlushAt?: string;
}
export declare const defaultLangfuseExporterConfig: LangfuseExporterConfig;
/** Small optional OTLP/HTTP exporter. Telemetry is deliberately outside the
 * worker control path: failures only affect these local stats. */
export declare class LangfuseExporter {
  readonly enabled: boolean;
  private readonly config;
  private readonly queue;
  private readonly unsubscribe;
  private timer?;
  private flushing;
  private sent;
  private dropped;
  private failed;
  private lastError?;
  private lastFlushAt?;
  constructor(options: {
    store: WorkerStore;
    config?: Partial<LangfuseExporterConfig>;
    stateDir?: string;
  });
  start(): void;
  enqueue(event: WorkerEvent): void;
  flush(): Promise<void>;
  stats(): LangfuseExporterStats;
  stop(): Promise<void>;
  private eventSpan;
}
export declare function redactPayload(value: unknown): unknown;
export type WorkerClientFactory = (target: AcpClientTarget, handlers: Parameters<typeof AcpWorkerClient.connect>[0]["handlers"]) => AcpWorkerClient;
export interface WorkerManagerOptions {
  store: WorkerStore;
  worktreeManager?: GitWorktreeManager;
  runtimeRegistry?: RuntimeRegistry;
  clientFactory?: WorkerClientFactory;
  maxConcurrentWorkers?: number;
  maxQueuedInstructions?: number;
  idleRetentionMs?: number;
  authority?: WorkerDecisionAuthority;
}
type EventListener = (event: WorkerEvent) => void;
export declare const projectDevelopmentAuthority: WorkerDecisionAuthority;
export declare class WorkerManager {
  readonly store: WorkerStore;
  private readonly worktreeManager;
  private readonly runtimeRegistry;
  private readonly clientFactory;
  private readonly maxConcurrentWorkers;
  private readonly maxQueuedInstructions;
  private readonly idleRetentionMs;
  private readonly authority;
  private readonly runtimes;
  private readonly queuedWorkerIds;
  private readonly pendingResolvers;
  private readonly launchOptions;
  private readonly listeners;
  private readonly startPromises;
  private shuttingDown;
  private readonly unsubscribeStore;
  constructor(options: WorkerManagerOptions);
  onEvent(listener: EventListener): () => void;
  spawnWorker(input: SpawnWorkerInput): Promise<WorkerRecord>;
  listWorkers(filter?: {
    status?: WorkerStatus | WorkerStatus[];
    activeOnly?: boolean;
  }): WorkerRecord[];
  getWorker(workerId: string): WorkerRecord | undefined;
  inspectRequest(workerId: string, requestId: string): PendingWorkerRequest | undefined;
  workerActivity(workerId: string, options?: {
    sinceSequence?: number;
    limit?: number;
    collapseNested?: boolean;
  }): {
    workerId: string;
    events: WorkerEvent<"acp_config_applied" | "acp_config_update" | "acp_initialized" | "acp_prompt_finished" | "acp_request_closed" | "acp_request_opened" | "acp_session_started" | "acp_update" | "approval_decision_dispatch" | "approval_decision_intent" | "instruction_cancelled" | "instruction_completed" | "instruction_dispatched" | "instruction_failed" | "instruction_invalidated" | "instruction_queued" | "verification_completed" | "verification_started" | "worker_cancel_sent" | "worker_cancelled" | "worker_completed" | "worker_disconnected" | "worker_failed" | "worker_idle" | "worker_patch" | "worker_queued" | "worker_reconciled" | "worker_registered" | "worker_reopened" | "worker_runtime_closed" | "worker_started" | "worker_status_changed", unknown>[];
    latestSequence: number;
    truncated: boolean;
    collapsedNestedCount: number;
  };
  steerWorker(workerId: string, text: string, deliveryPolicy?: InstructionDeliveryPolicy): Promise<InstructionReceipt>;
  enqueueInstruction(workerId: string, text: string, deliveryPolicy?: InstructionDeliveryPolicy): Promise<InstructionReceipt>;
  cancelWorker(workerId: string): Promise<void>;
  respondPermission(workerId: string, requestId: string, optionId: string, options?: {
    source?: "model" | "tui";
    allowPersistent?: boolean;
  }): Promise<void>;
  cancelPermission(workerId: string, requestId: string, options?: {
    source?: "model" | "tui";
  }): Promise<void>;
  respondElicitation(workerId: string, requestId: string, response: acp.CreateElicitationResponse, options?: {
    source?: "model" | "tui";
  }): Promise<void>;
  /** Selects an OpenCode primary agent. This is intentionally not a generic
   * permission escalation mechanism. */
  setSessionAgent(workerId: string, agent: string): Promise<void>;
  recordVerification(workerId: string, verification: WorkerRecord["verification"]): Promise<void>;
  reconcile(): Promise<void>;
  waitForWorker(workerId: string, timeoutMs?: number): Promise<WorkerRecord>;
  waitForIdle(workerId: string, timeoutMs?: number): Promise<WorkerRecord>;
  shutdown(): Promise<void>;
  private pumpQueue;
  private startWorker;
  private prepareWorkspace;
  private drainInstructions;
  private scheduleIdle;
  private finalizeIdleWorker;
  private finishCancelled;
  private cleanupRuntime;
  private handleUpdate;
  private handlePermission;
  private handleElicitation;
  private resolvePending;
  private invalidateOpenRequests;
  private handleConnectionClosed;
  private applySessionConfigOption;
  private applySessionAgent;
  private failWorker;
  private patchCapabilities;
  private patchEffectiveConfig;
  private requireWorker;
}
export declare function isNestedAcpUpdate(event: WorkerEvent): boolean;
export declare function collapseNestedAcpEvents(events: WorkerEvent[]): WorkerEvent[];
export {};