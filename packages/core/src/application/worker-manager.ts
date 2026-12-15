import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import type { RuntimeRegistry } from "../domain/runtime/types.js";
import {
  activeWorkerStatuses,
  terminalWorkerStatuses,
  type DecisionValidation,
  type InstructionDeliveryPolicy,
  type InstructionReceipt,
  type PendingWorkerRequest,
  type SpawnWorkerInput,
  type WorkerCapabilities,
  type WorkerDecisionAuthority,
  type WorkerEvent,
  type WorkerInstruction,
  type WorkerLaunchMetadata,
  type WorkerLaunchOptions,
  type WorkerOperationSummary,
  type WorkerRecord,
  type WorkerStatus,
  type WorkerWorkspace,
} from "../domain/worker/types.js";
import {
  DEFAULT_PROVIDER_POLICY,
  modelSatisfiesProviderPolicy,
  parseProviderPolicy,
  selectPolicyCompliantModel,
  type ProviderPolicy,
} from "../domain/worker/provider-policy.js";
import { AcpWorkerClient, type AcpClientTarget } from "../infrastructure/acp/index.js";
import { WorkerStore } from "../infrastructure/persistence/index.js";
import { createDefaultRuntimeRegistry } from "../infrastructure/runtimes/index.js";
import { GitWorktreeManager } from "../infrastructure/workspace/index.js";
import { errorInfo, isoNow, jsonClone, newId } from "../shared/json.js";

export type WorkerClientFactory = (
  target: AcpClientTarget,
  handlers: Parameters<typeof AcpWorkerClient.connect>[0]["handlers"],
) => AcpWorkerClient;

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

interface ActiveRuntime {
  workerId: string;
  runtimeId: string;
  client?: AcpWorkerClient;
  acpSessionId?: string;
  configOptions?: acp.SessionConfigOption[];
  modes?: acp.SessionModeState;
  cancelRequested: boolean;
  closing: boolean;
  outputText: string;
  activeInstructionId?: string;
  draining: boolean;
  idleTimer?: NodeJS.Timeout;
}

interface PendingResolver {
  workerId: string;
  runtimeId: string;
  acpSessionId?: string;
  kind: PendingWorkerRequest["kind"];
  resolve: (response: acp.RequestPermissionResponse | acp.CreateElicitationResponse) => void;
}

type EventListener = (event: WorkerEvent) => void;

export const projectDevelopmentAuthority: WorkerDecisionAuthority = {
  profileName: "project-development",
  revision: 1,
  allowPersistentApprovals: false,
  allowedActions: [
    "read",
    "edit",
    "write",
    "patch",
    "shell",
    "execute",
    "external_directory",
    "webfetch",
    "websearch",
  ],
  deniedActions: ["subagent", "task"],
  outsideAuthority: "operator",
};

export class WorkerManager {
  readonly store: WorkerStore;
  private readonly worktreeManager: GitWorktreeManager;
  private readonly runtimeRegistry: RuntimeRegistry;
  private readonly clientFactory: WorkerClientFactory;
  private readonly maxConcurrentWorkers: number;
  private readonly maxQueuedInstructions: number;
  private readonly idleRetentionMs: number;
  private readonly authority: WorkerDecisionAuthority;
  private readonly runtimes = new Map<string, ActiveRuntime>();
  private readonly queuedWorkerIds: string[] = [];
  private readonly pendingResolvers = new Map<string, PendingResolver>();
  private readonly launchOptions = new Map<string, WorkerLaunchOptions>();
  private readonly listeners = new Set<EventListener>();
  private readonly startPromises = new Map<string, Promise<void>>();
  private shuttingDown = false;
  private readonly unsubscribeStore: () => void;

  constructor(options: WorkerManagerOptions) {
    this.store = options.store;
    this.worktreeManager = options.worktreeManager ?? new GitWorktreeManager();
    this.runtimeRegistry = options.runtimeRegistry ?? createDefaultRuntimeRegistry();
    this.maxConcurrentWorkers = options.maxConcurrentWorkers ?? 2;
    this.maxQueuedInstructions = options.maxQueuedInstructions ?? 8;
    this.idleRetentionMs = options.idleRetentionMs ?? 120_000;
    this.authority = options.authority ?? projectDevelopmentAuthority;
    this.clientFactory =
      options.clientFactory ??
      ((target, handlers) => AcpWorkerClient.connect({ target, handlers }));
    this.unsubscribeStore = this.store.onEvent((event) => {
      for (const listener of this.listeners) listener(event);
    });
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async spawnWorker(input: SpawnWorkerInput): Promise<WorkerRecord> {
    if (!input.prompt.trim()) throw new Error("worker prompt must not be empty");
    const runtime = this.runtimeRegistry.resolve(input.launch?.runtime);
    const launchOptions = runtime.normalizeOptions(input.launch ?? {});
    const workspace: WorkerWorkspace = {
      type: input.workspacePolicy ?? "git-worktree",
      path: path.resolve(input.cwd ?? input.repoRoot ?? process.cwd()),
      repoRoot: input.repoRoot ? path.resolve(input.repoRoot) : undefined,
      baseRef: input.baseRef,
    };
    const record = await this.store.registerWorker({
      prompt: input.prompt,
      title: input.title,
      taskId: input.taskId,
      parentTaskId: input.parentTaskId,
      piSessionId: input.piSessionId,
      workspace,
      launch: provisionalLaunchMetadata(launchOptions),
      metadata: input.metadata,
    });
    this.launchOptions.set(record.workerId, launchOptions);
    this.queuedWorkerIds.push(record.workerId);
    await this.store.recordEvent(record.workerId, "worker_queued", {
      concurrencyLimit: this.maxConcurrentWorkers,
    });
    void this.pumpQueue();
    return record;
  }

  listWorkers(
    filter: { status?: WorkerStatus | WorkerStatus[]; activeOnly?: boolean } = {},
  ): WorkerRecord[] {
    return this.store.listWorkers(filter);
  }

  getWorker(workerId: string): WorkerRecord | undefined {
    return this.store.getWorker(workerId);
  }

  inspectRequest(workerId: string, requestId: string): PendingWorkerRequest | undefined {
    return this.store
      .getWorker(workerId)
      ?.pendingRequests.find((request) => request.requestId === requestId);
  }

  workerActivity(
    workerId: string,
    options: { sinceSequence?: number; limit?: number; collapseNested?: boolean } = {},
  ) {
    const allEvents = this.store.getEvents(workerId, options);
    const events =
      options.collapseNested === false ? allEvents : collapseNestedAcpEvents(allEvents);
    const worker = this.store.getWorker(workerId);
    return {
      workerId,
      events,
      latestSequence: worker?.eventSequence ?? 0,
      truncated: events.length === (options.limit ?? 100),
      collapsedNestedCount: allEvents.length - events.length,
    };
  }

  async steerWorker(
    workerId: string,
    text: string,
    deliveryPolicy: InstructionDeliveryPolicy = "enqueue",
  ): Promise<InstructionReceipt> {
    return this.enqueueInstruction(workerId, text, deliveryPolicy);
  }

  async enqueueInstruction(
    workerId: string,
    text: string,
    deliveryPolicy: InstructionDeliveryPolicy = "enqueue",
  ): Promise<InstructionReceipt> {
    if (!text.trim()) throw new Error("instruction text must not be empty");
    const worker = this.requireWorker(workerId);
    const runtime = this.runtimes.get(workerId);
    if (!runtime?.client || !runtime.acpSessionId) {
      throw new Error(`worker ${workerId} has no live OpenCode session`);
    }
    if (
      !activeWorkerStatuses.has(worker.status) ||
      worker.status === "queued" ||
      worker.status === "starting"
    ) {
      throw new Error(`worker ${workerId} cannot accept instructions while ${worker.status}`);
    }
    const queued = worker.instructions.filter((instruction) => instruction.status === "queued");
    if (queued.length >= this.maxQueuedInstructions) {
      throw new Error(`worker ${workerId} already has ${queued.length} queued instructions`);
    }
    if (deliveryPolicy === "interrupt-and-follow-up" && !runtime.activeInstructionId) {
      throw new Error("interrupt-and-follow-up requires an active prompt; use enqueue otherwise");
    }

    const now = isoNow();
    const instruction: WorkerInstruction = {
      instructionId: newId("ins"),
      workerId,
      runtimeId: runtime.runtimeId,
      acpSessionId: runtime.acpSessionId,
      text,
      deliveryPolicy,
      status: "queued",
      createdAt: now,
      updatedAt: now,
    };
    if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
    runtime.idleTimer = undefined;
    await this.store.recordEvent(workerId, "instruction_queued", { instruction });

    if (deliveryPolicy === "interrupt-and-follow-up") {
      await runtime.client.cancel(runtime.acpSessionId);
      await this.store.recordEvent(workerId, "worker_cancel_sent", {
        reason: "interrupt-and-follow-up",
        instructionId: instruction.instructionId,
      });
    }
    void this.drainInstructions(runtime);
    return {
      instructionId: instruction.instructionId,
      workerId,
      delivery: deliveryPolicy === "enqueue" ? "queued" : "interrupt-requested",
      position: queued.length + 1,
      activeInstructionId: runtime.activeInstructionId,
      queueDepth: queued.length + 1,
      message:
        deliveryPolicy === "enqueue"
          ? "Instruction queued; OpenCode will receive it after the active prompt settles."
          : "Cancellation requested for the active prompt; the follow-up will run after cancellation settles.",
    };
  }

  async cancelWorker(workerId: string): Promise<void> {
    this.requireWorker(workerId);
    const queueIndex = this.queuedWorkerIds.indexOf(workerId);
    if (queueIndex >= 0) {
      this.queuedWorkerIds.splice(queueIndex, 1);
      this.launchOptions.delete(workerId);
      await this.store.recordEvent(workerId, "worker_cancelled", {
        reason: "cancelled while queued",
      });
      return;
    }
    const runtime = this.runtimes.get(workerId);
    if (!runtime?.client || !runtime.acpSessionId) {
      throw new Error(`worker ${workerId} has no live OpenCode session to cancel`);
    }
    runtime.cancelRequested = true;
    if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
    runtime.idleTimer = undefined;

    const worker = this.requireWorker(workerId);
    for (const instruction of worker.instructions.filter((item) => item.status === "queued")) {
      await this.store.recordEvent(workerId, "instruction_cancelled", {
        instructionId: instruction.instructionId,
        reason: "worker cancellation clears unsent queued instructions by default",
      });
    }
    if (runtime.activeInstructionId) {
      await runtime.client.cancel(runtime.acpSessionId);
      await this.store.recordEvent(workerId, "worker_cancel_sent", {});
      await this.patchCapabilities(workerId, { cancellation: "supported" });
      return;
    }
    await this.store.recordEvent(workerId, "worker_cancelled", { reason: "cancelled while idle" });
    await this.cleanupRuntime(runtime, "cancelled");
  }

  async respondPermission(
    workerId: string,
    requestId: string,
    optionId: string,
    options: { source?: "model" | "tui"; allowPersistent?: boolean } = {},
  ): Promise<void> {
    const worker = this.requireWorker(workerId);
    const pending = worker.pendingRequests.find(
      (request) => request.requestId === requestId && request.kind === "permission",
    );
    if (!pending || pending.state !== "open") {
      throw new Error(`permission request ${requestId} is not open for worker ${workerId}`);
    }
    if (!pending.options?.some((option) => option.optionId === optionId)) {
      throw new Error(`permission option ${optionId} was not offered for request ${requestId}`);
    }
    const option = pending.options.find((item) => item.optionId === optionId);
    const validation = validateDecisionAuthority(pending, option, this.authority, options);
    if (!validation.allowed)
      throw new Error(validation.reason ?? "permission decision is outside authority");
    const response: acp.RequestPermissionResponse = { outcome: { outcome: "selected", optionId } };
    await this.resolvePending(
      workerId,
      requestId,
      response,
      "answered",
      options.source ?? "model",
      {
        kind: "permission",
        optionId,
        persistent: validation.persistent,
      },
    );
  }

  async cancelPermission(
    workerId: string,
    requestId: string,
    options: { source?: "model" | "tui" } = {},
  ): Promise<void> {
    const response: acp.RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
    await this.resolvePending(
      workerId,
      requestId,
      response,
      "cancelled",
      options.source ?? "model",
      {
        kind: "permission",
        cancelled: true,
      },
    );
  }

  async respondElicitation(
    workerId: string,
    requestId: string,
    response: acp.CreateElicitationResponse,
    options: { source?: "model" | "tui" } = {},
  ): Promise<void> {
    await this.resolvePending(
      workerId,
      requestId,
      response,
      "answered",
      options.source ?? "model",
      {
        kind: "elicitation",
        action: response.action,
      },
    );
  }

  /** Selects an OpenCode primary agent. This is intentionally not a generic
   * permission escalation mechanism. */
  async setSessionAgent(workerId: string, agent: string): Promise<void> {
    const runtime = this.runtimes.get(workerId);
    if (!runtime?.client || !runtime.acpSessionId) {
      throw new Error(`worker ${workerId} has no live OpenCode session in this supervisor process`);
    }
    await this.applySessionAgent(workerId, runtime.client, runtime.acpSessionId, runtime, agent);
    await this.patchEffectiveConfig(workerId, { agent });
  }

  async recordVerification(
    workerId: string,
    verification: WorkerRecord["verification"],
  ): Promise<void> {
    this.requireWorker(workerId);
    await this.store.updateVerification(workerId, verification);
  }

  async reconcile(): Promise<void> {
    for (const worker of this.store.listWorkers({ activeOnly: true })) {
      const runtime = this.runtimes.get(worker.workerId);
      if (runtime?.client && !runtime.closing) continue;
      if (worker.status === "queued" && this.queuedWorkerIds.includes(worker.workerId)) continue;
      await this.invalidateOpenRequests(worker.workerId, "supervisor restarted or runtime lost");
      for (const instruction of worker.instructions.filter(
        (item) => item.status === "queued" || item.status === "dispatching",
      )) {
        await this.store.invalidateInstruction(
          worker.workerId,
          instruction.instructionId,
          "supervisor restarted or runtime lost; uncertain work is not replayed",
        );
      }
      await this.store.markDisconnected(
        worker.workerId,
        "supervisor restarted or runtime lost; live execution state is unknown",
      );
      await this.store.recordEvent(worker.workerId, "worker_reconciled", {});
    }
  }

  async waitForWorker(workerId: string, timeoutMs = 10_000): Promise<WorkerRecord> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const worker = this.requireWorker(workerId);
      if (terminalWorkerStatuses.has(worker.status) || worker.status === "disconnected")
        return worker;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for worker ${workerId}`);
  }

  async waitForIdle(workerId: string, timeoutMs = 10_000): Promise<WorkerRecord> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const worker = this.requireWorker(workerId);
      if (
        worker.status === "idle" ||
        terminalWorkerStatuses.has(worker.status) ||
        worker.status === "disconnected"
      ) {
        return worker;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for worker ${workerId} to become idle`);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const runtime of this.runtimes.values()) {
      runtime.closing = true;
      if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
      await this.invalidateOpenRequests(runtime.workerId, "supervisor shutdown").catch(
        () => undefined,
      );
      await runtime.client?.dispose();
    }
    await Promise.allSettled(this.startPromises.values());
    this.unsubscribeStore();
  }

  private async pumpQueue(): Promise<void> {
    if (this.shuttingDown) return;
    const activeCount = [...this.runtimes.values()].filter((runtime) => !runtime.closing).length;
    let slots = this.maxConcurrentWorkers - activeCount;
    while (slots > 0 && this.queuedWorkerIds.length > 0) {
      const workerId = this.queuedWorkerIds.shift();
      if (!workerId) break;
      slots -= 1;
      const startPromise = (async () => {
        try {
          await this.startWorker(workerId);
        } catch (error) {
          await this.failWorker(workerId, error);
          const runtime = this.runtimes.get(workerId);
          if (runtime) await this.cleanupRuntime(runtime, "startup failed");
        } finally {
          this.startPromises.delete(workerId);
        }
      })();
      this.startPromises.set(workerId, startPromise);
    }
  }

  private async startWorker(workerId: string): Promise<void> {
    let worker = this.requireWorker(workerId);
    const runtime: ActiveRuntime = {
      workerId,
      runtimeId: newId("run"),
      cancelRequested: false,
      closing: false,
      outputText: "",
      draining: false,
    };
    this.runtimes.set(workerId, runtime);
    await this.store.patchWorker(workerId, { runtimeId: runtime.runtimeId });
    await this.store.setStatus(workerId, "starting", "worker selected from queue");
    await this.store.recordEvent(workerId, "worker_started", { runtimeId: runtime.runtimeId });

    const workspace = await this.prepareWorkspace(worker);
    await this.store.patchWorker(workerId, { workspace });
    worker = this.requireWorker(workerId);
    const runtimePort = this.runtimeRegistry.resolve(worker.launch.runtime);
    const options = this.launchOptions.get(workerId) ?? { runtime: "opencode" };
    const prepared = await runtimePort.prepareLaunch({
      worker,
      storeDirectory: this.store.directory,
      workspacePath: workspace.path,
      options,
      env: options.env ?? {},
    });
    await this.store.patchWorker(workerId, { launch: prepared.metadata });

    const target: AcpClientTarget = {
      kind: "process",
      command: prepared.command,
      args: prepared.args,
      cwd: workspace.path,
      env: prepared.env,
    };
    const client = this.clientFactory(target, {
      onUpdate: (notification) => void this.handleUpdate(runtime, notification),
      onPermission: (request) => this.handlePermission(runtime, request),
      onElicitation: (request) => this.handleElicitation(runtime, request),
      onClosed: () => void this.handleConnectionClosed(runtime),
    });
    runtime.client = client;
    const initialize = await client.initialize();
    await this.store.recordEvent(workerId, "acp_initialized", { response: initialize });
    await this.patchCapabilities(workerId, runtimePort.inferCapabilities?.(initialize) ?? {});

    const session = await client.newSession({
      cwd: workspace.path,
      mcpServers: [],
      additionalDirectories: prepared.metadata.additionalDirectories,
      _meta: prepared.sessionMeta,
    });
    runtime.acpSessionId = session.sessionId;
    runtime.configOptions = session.configOptions ?? undefined;
    runtime.modes = session.modes ?? undefined;
    await this.store.recordEvent(workerId, "acp_session_started", {
      acpSessionId: session.sessionId,
      modes: session.modes,
      configOptions: session.configOptions,
      response: session,
    });

    const providerPolicy: ProviderPolicy = parseProviderPolicy(prepared.metadata.providerPolicy);
    await this.patchEffectiveConfig(workerId, { providerPolicy });
    if (prepared.metadata.model) {
      if (!modelSatisfiesProviderPolicy(prepared.metadata.model, providerPolicy)) {
        throw new Error(
          `requested model ${prepared.metadata.model} violates provider policy ${providerPolicy}; ` +
            `change the Pi setting opencodeSupervisor.providerPolicy to allow this provider bucket`,
        );
      }
      await this.applySessionConfigOption(
        workerId,
        client,
        session.sessionId,
        runtime,
        "model",
        prepared.metadata.model,
      );
      await this.patchEffectiveConfig(workerId, { model: prepared.metadata.model });
    } else if (providerPolicy !== "both") {
      const modelOption = findConfigOption(runtime.configOptions, "model", ["model"]);
      const advertised =
        modelOption?.type === "select" ? flattenConfigValues(modelOption.options) : [];
      const currentValue =
        modelOption && "currentValue" in modelOption
          ? (modelOption as { currentValue?: unknown }).currentValue
          : undefined;
      const currentModel = typeof currentValue === "string" ? currentValue : undefined;
      if (!modelSatisfiesProviderPolicy(currentModel, providerPolicy)) {
        const fallback = selectPolicyCompliantModel(currentModel, advertised, providerPolicy);
        if (!fallback) {
          throw new Error(
            `session default model ${currentModel ?? "(none)"} violates provider policy ${providerPolicy} ` +
              `and OpenCode advertises no compliant model`,
          );
        }
        await this.applySessionConfigOption(
          workerId,
          client,
          session.sessionId,
          runtime,
          "model",
          fallback,
        );
        await this.patchEffectiveConfig(workerId, {
          model: fallback,
          providerPolicy,
        });
      } else if (currentModel) {
        await this.patchEffectiveConfig(workerId, { model: currentModel, providerPolicy });
      }
    }
    if (prepared.metadata.effort) {
      await this.applySessionConfigOption(
        workerId,
        client,
        session.sessionId,
        runtime,
        "effort",
        prepared.metadata.effort,
      );
      await this.patchEffectiveConfig(workerId, { effort: prepared.metadata.effort });
    }
    if (prepared.metadata.agent) {
      await this.applySessionAgent(
        workerId,
        client,
        session.sessionId,
        runtime,
        prepared.metadata.agent,
      );
      await this.patchEffectiveConfig(workerId, { agent: prepared.metadata.agent });
    }

    const instruction: WorkerInstruction = {
      instructionId: newId("ins"),
      workerId,
      runtimeId: runtime.runtimeId,
      acpSessionId: session.sessionId,
      text: worker.prompt,
      deliveryPolicy: "enqueue",
      status: "queued",
      createdAt: isoNow(),
      updatedAt: isoNow(),
    };
    await this.store.recordEvent(workerId, "instruction_queued", { instruction });
    void this.drainInstructions(runtime);
  }

  private async prepareWorkspace(worker: WorkerRecord): Promise<WorkerWorkspace> {
    if (worker.workspace.type !== "git-worktree") return worker.workspace;
    return this.worktreeManager.prepare({
      workerId: worker.workerId,
      repoRoot: worker.workspace.repoRoot ?? worker.workspace.path,
      baseRef: worker.workspace.baseRef,
    });
  }

  private async drainInstructions(runtime: ActiveRuntime): Promise<void> {
    if (runtime.draining || runtime.closing) return;
    runtime.draining = true;
    try {
      for (;;) {
        const worker = this.store.getWorker(runtime.workerId);
        if (!worker || !runtime.client || !runtime.acpSessionId || runtime.closing) return;
        const next = worker.instructions.find((instruction) => instruction.status === "queued");
        if (!next) return;
        runtime.activeInstructionId = next.instructionId;
        runtime.outputText = "";
        await this.store.recordEvent(runtime.workerId, "instruction_dispatched", {
          instructionId: next.instructionId,
          runtimeId: runtime.runtimeId,
          acpSessionId: runtime.acpSessionId,
        });
        try {
          const response = await runtime.client.prompt(runtime.acpSessionId, next.text);
          await this.store.recordEvent(runtime.workerId, "acp_prompt_finished", {
            instructionId: next.instructionId,
            response,
          });
          if (response.stopReason === "cancelled") {
            await this.store.recordEvent(runtime.workerId, "instruction_cancelled", {
              instructionId: next.instructionId,
              stopReason: response.stopReason,
              reason: runtime.cancelRequested ? "worker cancelled" : "prompt cancelled",
            });
          } else if (response.stopReason === "end_turn") {
            await this.store.recordEvent(runtime.workerId, "instruction_completed", {
              instructionId: next.instructionId,
              stopReason: response.stopReason,
              resultText: runtime.outputText,
            });
          } else {
            await this.store.recordEvent(runtime.workerId, "instruction_failed", {
              instructionId: next.instructionId,
              stopReason: response.stopReason,
              error: {
                message: `OpenCode stopped with ${response.stopReason}`,
                code: response.stopReason,
              },
            });
          }
        } catch (error) {
          const info = errorInfo(error);
          if (runtime.closing || this.shuttingDown) {
            await this.store.recordEvent(runtime.workerId, "instruction_invalidated", {
              instructionId: next.instructionId,
              reason: `runtime closed before completion was known: ${info.message}`,
            });
          } else {
            await this.store.recordEvent(runtime.workerId, "instruction_failed", {
              instructionId: next.instructionId,
              error: info,
            });
          }
          if (!runtime.cancelRequested) throw error;
        } finally {
          runtime.activeInstructionId = undefined;
        }
        if (runtime.cancelRequested) {
          await this.finishCancelled(runtime);
          return;
        }
      }
    } catch (error) {
      if (!runtime.closing && !runtime.cancelRequested && !this.shuttingDown) {
        await this.failWorker(runtime.workerId, error);
        await this.cleanupRuntime(runtime, "instruction dispatch failed");
      }
    } finally {
      runtime.draining = false;
      if (!runtime.closing && !runtime.cancelRequested) {
        const worker = this.store.getWorker(runtime.workerId);
        const hasQueued = worker?.instructions.some(
          (instruction) => instruction.status === "queued",
        );
        if (hasQueued && runtime.client && runtime.acpSessionId)
          void this.drainInstructions(runtime);
        else if (worker) this.scheduleIdle(runtime);
      }
    }
  }

  private scheduleIdle(runtime: ActiveRuntime): void {
    if (runtime.closing || runtime.activeInstructionId || !this.runtimes.has(runtime.workerId))
      return;
    void (async () => {
      const worker = this.store.getWorker(runtime.workerId);
      if (!worker || worker.status === "idle" || terminalWorkerStatuses.has(worker.status)) return;
      if (
        worker.instructions.some(
          (instruction) => instruction.status === "queued" || instruction.status === "dispatching",
        )
      )
        return;
      const result = worker.result ? { ...worker.result, partial: false } : undefined;
      await this.store.patchWorker(runtime.workerId, result ? { result } : {});
      await this.store.setStatus(
        runtime.workerId,
        "idle",
        "instruction queue settled; process retained briefly",
      );
      await this.store.recordEvent(runtime.workerId, "worker_idle", {
        idleRetentionMs: this.idleRetentionMs,
      });
      runtime.idleTimer = setTimeout(() => {
        void this.finalizeIdleWorker(runtime.workerId);
      }, this.idleRetentionMs);
      runtime.idleTimer.unref?.();
    })();
  }

  private async finalizeIdleWorker(workerId: string): Promise<void> {
    const runtime = this.runtimes.get(workerId);
    if (!runtime || runtime.activeInstructionId || runtime.closing) return;
    const worker = this.store.getWorker(workerId);
    if (
      !worker ||
      worker.instructions.some(
        (instruction) => instruction.status === "queued" || instruction.status === "dispatching",
      )
    )
      return;
    await this.invalidateOpenRequests(workerId, "worker finalized after idle retention");
    await this.store.recordEvent(workerId, "worker_completed", {
      result: {
        ...(worker.result ?? { completedAt: isoNow() }),
        partial: false,
      },
    });
    await this.cleanupRuntime(runtime, "idle retention elapsed");
  }

  private async finishCancelled(runtime: ActiveRuntime): Promise<void> {
    const worker = this.store.getWorker(runtime.workerId);
    if (worker && worker.status !== "cancelled") {
      await this.store.recordEvent(runtime.workerId, "worker_cancelled", { reason: "cancelled" });
    }
    await this.cleanupRuntime(runtime, "cancelled");
  }

  private async cleanupRuntime(runtime: ActiveRuntime, reason: string): Promise<void> {
    if (runtime.closing) return;
    runtime.closing = true;
    if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
    await this.invalidateOpenRequests(runtime.workerId, `worker runtime closed: ${reason}`).catch(
      () => undefined,
    );
    if (runtime.client && runtime.acpSessionId) {
      await runtime.client.closeSession(runtime.acpSessionId).catch(() => undefined);
    }
    await runtime.client?.dispose();
    await this.store
      .recordEvent(runtime.workerId, "worker_runtime_closed", { reason })
      .catch(() => undefined);
    this.runtimes.delete(runtime.workerId);
    this.launchOptions.delete(runtime.workerId);
    void this.pumpQueue();
  }

  private async handleUpdate(
    runtime: ActiveRuntime,
    notification: acp.SessionNotification,
  ): Promise<void> {
    const update = notification.update;
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      runtime.outputText = `${runtime.outputText}${update.content.text}`.slice(-128 * 1024);
    }
    await this.store
      .appendAcpUpdate(runtime.workerId, jsonClone(notification))
      .catch(() => undefined);
  }

  private handlePermission(
    runtime: ActiveRuntime,
    request: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const requestId = newId("req");
    const operation = summarizeOperation(request);
    const nested = hasChildRequestMeta(request.toolCall as { _meta?: unknown });
    const summary = nested
      ? `[nested subagent] ${operation.title ?? request.toolCall.toolCallId}`
      : (operation.title ?? request.toolCall.toolCallId);
    const promise = new Promise<acp.RequestPermissionResponse>((resolve) => {
      this.pendingResolvers.set(pendingKey(runtime.workerId, requestId), {
        workerId: runtime.workerId,
        runtimeId: runtime.runtimeId,
        acpSessionId: runtime.acpSessionId,
        kind: "permission",
        resolve: resolve as PendingResolver["resolve"],
      });
    });
    void this.store.openRequest(runtime.workerId, {
      requestId,
      workerId: runtime.workerId,
      runtimeId: runtime.runtimeId,
      acpSessionId: runtime.acpSessionId,
      kind: "permission",
      summary,
      nested,
      authorityRevision: this.authority.revision,
      toolCallId: request.toolCall.toolCallId,
      operation,
      options: request.options.map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind,
      })),
      details: jsonClone(request),
    });
    return promise;
  }

  private handleElicitation(
    runtime: ActiveRuntime,
    request: acp.CreateElicitationRequest,
  ): Promise<acp.CreateElicitationResponse> {
    const requestId = newId("req");
    const promise = new Promise<acp.CreateElicitationResponse>((resolve) => {
      this.pendingResolvers.set(pendingKey(runtime.workerId, requestId), {
        workerId: runtime.workerId,
        runtimeId: runtime.runtimeId,
        acpSessionId: runtime.acpSessionId,
        kind: "elicitation",
        resolve: resolve as PendingResolver["resolve"],
      });
    });
    void this.store.openRequest(runtime.workerId, {
      requestId,
      workerId: runtime.workerId,
      runtimeId: runtime.runtimeId,
      acpSessionId: runtime.acpSessionId,
      kind: "elicitation",
      summary: request.message,
      authorityRevision: this.authority.revision,
      details: jsonClone(request),
    });
    return promise;
  }

  private async resolvePending(
    workerId: string,
    requestId: string,
    response: acp.RequestPermissionResponse | acp.CreateElicitationResponse,
    state: "answered" | "cancelled",
    source: "model" | "tui",
    decision: Record<string, unknown>,
  ): Promise<void> {
    const key = pendingKey(workerId, requestId);
    const resolver = this.pendingResolvers.get(key);
    const runtime = this.runtimes.get(workerId);
    if (!resolver || !runtime || resolver.runtimeId !== runtime.runtimeId) {
      throw new Error(`request ${requestId} is stale and must not be answered`);
    }
    await this.store.beginRequestDecision({
      workerId,
      requestId,
      runtimeId: runtime.runtimeId,
      acpSessionId: runtime.acpSessionId,
      authorityRevision: this.authority.revision,
      decision,
      source,
    });
    try {
      resolver.resolve(response);
      await this.store.recordDecisionDispatch({ workerId, requestId, ok: true, transport: "acp" });
    } catch (error) {
      await this.store.recordDecisionDispatch({
        workerId,
        requestId,
        ok: false,
        transport: "acp",
        error,
      });
      await this.store.closeRequest(
        workerId,
        requestId,
        "invalidated",
        response,
        errorInfo(error).message,
      );
      throw error;
    }
    this.pendingResolvers.delete(key);
    await this.store.closeRequest(workerId, requestId, state, jsonClone(response));
    await this.patchCapabilities(
      workerId,
      resolver.kind === "permission"
        ? { permissionRequests: "supported" }
        : { questions: "supported" },
    );
  }

  private async invalidateOpenRequests(workerId: string, reason: string): Promise<void> {
    const worker = this.store.getWorker(workerId);
    if (!worker) return;
    for (const pending of worker.pendingRequests.filter(
      (request) => request.state === "open" || request.state === "deciding",
    )) {
      const key = pendingKey(workerId, pending.requestId);
      const resolver = this.pendingResolvers.get(key);
      const response: acp.RequestPermissionResponse | acp.CreateElicitationResponse =
        pending.kind === "permission"
          ? ({ outcome: { outcome: "cancelled" } } as acp.RequestPermissionResponse)
          : ({ action: "cancel" } as acp.CreateElicitationResponse);
      await this.store
        .closeRequest(workerId, pending.requestId, "invalidated", response, reason)
        .catch(() => undefined);
      this.pendingResolvers.delete(key);
      resolver?.resolve(response);
    }
  }

  private async handleConnectionClosed(runtime: ActiveRuntime): Promise<void> {
    if (runtime.closing) return;
    const worker = this.store.getWorker(runtime.workerId);
    if (!worker || !activeWorkerStatuses.has(worker.status)) return;
    await this.invalidateOpenRequests(runtime.workerId, "ACP connection closed");
    await this.store.markDisconnected(runtime.workerId, "ACP connection closed unexpectedly");
    await this.cleanupRuntime(runtime, "connection closed");
  }

  private async applySessionConfigOption(
    workerId: string,
    client: AcpWorkerClient,
    acpSessionId: string,
    runtime: ActiveRuntime,
    category: "model" | "effort",
    value: string,
  ): Promise<void> {
    const aliases = category === "model" ? ["model"] : ["effort", "thought_level"];
    const option = findConfigOption(runtime.configOptions, category, aliases);
    if (!option) {
      throw new Error(
        `requested ${category} ${value}, but OpenCode did not advertise a ${category} config option`,
      );
    }
    const values = option.type === "select" ? flattenConfigValues(option.options) : [];
    if (values.length > 0 && !values.includes(value)) {
      throw new Error(
        `requested ${category} ${value} is not advertised by OpenCode: ${values.join(", ")}`,
      );
    }
    if (option.type === "boolean") return;
    const configured = await client.setConfigOption({
      sessionId: acpSessionId,
      configId: option.id,
      value,
    });
    runtime.configOptions = configured.configOptions ?? runtime.configOptions;
    await this.store.recordEvent(workerId, "acp_config_applied", {
      configId: option.id,
      category,
      value,
      transport: "session/set_config_option",
      response: configured,
    });
  }

  private async applySessionAgent(
    workerId: string,
    client: AcpWorkerClient,
    acpSessionId: string,
    runtime: ActiveRuntime,
    agent: string,
  ): Promise<void> {
    if (runtime.modes?.availableModes?.length) {
      const valid = runtime.modes.availableModes.some((entry) => entry.id === agent);
      if (!valid) {
        throw new Error(
          `requested OpenCode agent ${agent} is not advertised: ${runtime.modes.availableModes.map((entry) => entry.id).join(", ")}`,
        );
      }
      const response = await client.setMode({ sessionId: acpSessionId, modeId: agent });
      await this.store.recordEvent(workerId, "acp_config_applied", {
        configId: "mode",
        category: "mode",
        value: agent,
        transport: "session/set_mode",
        response,
      });
      return;
    }
    const option = findConfigOption(runtime.configOptions, "mode", ["mode", "agent"]);
    if (!option)
      throw new Error(`OpenCode did not advertise an agent/mode config option for ${agent}`);
    const values = option.type === "select" ? flattenConfigValues(option.options) : [];
    if (values.length > 0 && !values.includes(agent)) {
      throw new Error(`requested OpenCode agent ${agent} is not advertised: ${values.join(", ")}`);
    }
    if (option.type === "boolean") return;
    const configured = await client.setConfigOption({
      sessionId: acpSessionId,
      configId: option.id,
      value: agent,
    });
    runtime.configOptions = configured.configOptions ?? runtime.configOptions;
    await this.store.recordEvent(workerId, "acp_config_applied", {
      configId: option.id,
      category: "mode",
      value: agent,
      transport: "session/set_config_option",
      response: configured,
    });
  }

  private async failWorker(workerId: string, error: unknown): Promise<void> {
    const info = errorInfo(error);
    await this.store
      .recordEvent(workerId, "worker_failed", { error: { ...info, at: isoNow() } })
      .catch(() => undefined);
  }

  private async patchCapabilities(
    workerId: string,
    patch: Partial<WorkerCapabilities>,
  ): Promise<void> {
    const worker = this.store.getWorker(workerId);
    if (!worker) return;
    await this.store
      .patchWorker(workerId, { capabilities: { ...worker.capabilities, ...patch } })
      .catch(() => undefined);
  }

  private async patchEffectiveConfig(
    workerId: string,
    patch: Partial<NonNullable<WorkerRecord["effectiveConfig"]>>,
  ): Promise<void> {
    const worker = this.store.getWorker(workerId);
    if (!worker) return;
    await this.store.patchWorker(workerId, {
      effectiveConfig: {
        ...(worker.effectiveConfig ?? { updatedAt: isoNow() }),
        ...patch,
        updatedAt: isoNow(),
      },
    });
  }

  private requireWorker(workerId: string): WorkerRecord {
    const worker = this.store.getWorker(workerId);
    if (!worker) throw new Error(`unknown worker: ${workerId}`);
    return worker;
  }
}

function provisionalLaunchMetadata(options: WorkerLaunchOptions): WorkerLaunchMetadata {
  return {
    runtime: "opencode",
    command: options.command ?? "@opencode/cli",
    args: [...(options.args ?? [])],
    commandResolution: options.command ? "explicit" : "packaged",
    agent: options.agent ?? options.mode,
    requestedModeAlias: options.mode,
    model: options.model,
    effort: options.effort,
    providerPolicy: options.providerPolicy ?? DEFAULT_PROVIDER_POLICY,
    envPassthrough: [...(options.envPassthrough ?? [])],
    envKeys: Object.keys(options.env ?? {}).sort(),
    configKeys: Object.keys(options.opencodeConfig ?? {}).sort(),
    wireProtocolVersion: 1,
    credentialKinds: [],
    additionalDirectories: options.additionalDirectories,
    clientServices: "minimal",
    nestedDelegation: options.nestedDelegation ?? "disabled",
  };
}

function pendingKey(workerId: string, requestId: string): string {
  return `${workerId}:${requestId}`;
}

function findConfigOption(
  configOptions: acp.SessionConfigOption[] | undefined,
  category: "model" | "mode" | "effort",
  aliases: readonly string[],
): acp.SessionConfigOption | undefined {
  const names = new Set([category, ...aliases]);
  return configOptions?.find(
    (item) => (item.category && names.has(item.category)) || names.has(item.id),
  );
}

function flattenConfigValues(options: acp.SessionConfigSelectOptions | undefined): string[] {
  if (!options) return [];
  return options.flatMap((option) =>
    "options" in option ? option.options.map((item) => item.value) : [option.value],
  );
}

function summarizeOperation(request: acp.RequestPermissionRequest): WorkerOperationSummary {
  const toolCall = request.toolCall as acp.RequestPermissionRequest["toolCall"] & {
    rawInput?: unknown;
    content?: unknown;
  };
  const raw = isRecord(toolCall.rawInput) ? toolCall.rawInput : undefined;
  const command = stringValue(raw?.command) ?? stringValue(raw?.cmd);
  const cwd =
    stringValue(raw?.cwd) ?? stringValue(raw?.workdir) ?? stringValue(raw?.workingDirectory);
  const directPath =
    stringValue(raw?.file_path) ?? stringValue(raw?.filePath) ?? stringValue(raw?.path);
  const paths = uniqueStrings([
    directPath,
    ...((toolCall.locations ?? []) as Array<{ path?: string }>).map((location) => location.path),
  ]);
  const resources = uniqueStrings([
    stringValue(raw?.resource),
    stringValue(raw?.url),
    stringValue(raw?.pattern),
  ]);
  const toolName = stringValue(toolCall.name) ?? stringValue(raw?.tool) ?? undefined;
  const action = inferAction(toolCall.kind, toolName);
  const rawInputKnown = raw !== undefined && Object.keys(raw).length > 0;
  const materialScopeKnown =
    action === "shell" || action === "execute"
      ? Boolean(command)
      : action === "edit" ||
          action === "write" ||
          action === "patch" ||
          action === "read" ||
          action === "external_directory"
        ? paths.length > 0 || resources.length > 0
        : rawInputKnown || paths.length > 0 || Boolean(command);
  const unknownFields: string[] = [];
  if (!rawInputKnown) unknownFields.push("rawInput");
  if ((action === "shell" || action === "execute") && !command) unknownFields.push("command");
  if (!materialScopeKnown) unknownFields.push("materialScope");
  return {
    title: toolCall.title ?? undefined,
    action,
    toolName,
    toolCallId: toolCall.toolCallId,
    command,
    cwd,
    paths,
    resources,
    rawInputKnown,
    materialScopeKnown,
    diffPreview: extractDiffPreview(toolCall.content),
    unknownFields,
  };
}

function validateDecisionAuthority(
  pending: PendingWorkerRequest,
  option: { optionId: string; name: string; kind?: string } | undefined,
  authority: WorkerDecisionAuthority,
  decisionOptions: { allowPersistent?: boolean } = {},
): DecisionValidation {
  const operation = pending.operation;
  const persistent =
    option?.optionId === "always" ||
    option?.kind === "allow_always" ||
    /always/i.test(option?.name ?? "");
  if (persistent && !(authority.allowPersistentApprovals || decisionOptions.allowPersistent)) {
    return {
      allowed: false,
      persistent,
      operation,
      reason: "persistent approvals require explicit authority and are disabled for this profile",
    };
  }
  if (!operation) {
    return {
      allowed: false,
      persistent,
      reason: "permission request has no structured operation summary",
    };
  }
  const action = operation.action ?? "unknown";
  if (authority.deniedActions.includes(action)) {
    return {
      allowed: false,
      persistent,
      operation,
      reason: `action ${action} is denied by authority profile`,
    };
  }
  if (!authority.allowedActions.includes(action)) {
    return {
      allowed: false,
      persistent,
      operation,
      reason: `action ${action} is outside authority profile ${authority.profileName}`,
    };
  }
  if (!operation.materialScopeKnown) {
    return {
      allowed: false,
      persistent,
      operation,
      reason: "material operation scope is unknown; refusing approval under the authority profile",
    };
  }
  return { allowed: true, persistent, operation };
}

function inferAction(kind: unknown, toolName: string | undefined): string | undefined {
  const kindText = typeof kind === "string" ? kind : undefined;
  const name = toolName?.toLowerCase();
  if (name === "bash" || name === "shell" || kindText === "execute") return "shell";
  if (name === "write") return "write";
  if (name === "patch" || name === "applypatch") return "patch";
  if (name === "edit") return "edit";
  if (name === "read") return "read";
  if (name === "webfetch") return "webfetch";
  if (name === "websearch") return "websearch";
  if (name === "task" || name === "subagent") return "subagent";
  return kindText ?? name;
}

function extractDiffPreview(content: unknown): unknown {
  if (!Array.isArray(content)) return undefined;
  const diffs = content.filter((item) => isRecord(item) && item.type === "diff");
  return diffs.length ? jsonClone(diffs) : undefined;
}

function hasChildRequestMeta(toolCall: { _meta?: unknown }): boolean {
  const meta = toolCall._meta;
  if (!isRecord(meta)) return false;
  const opencode = meta.opencode;
  return isRecord(opencode) && Boolean(opencode.childSessionId || opencode.child);
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNestedAcpUpdate(event: WorkerEvent): boolean {
  if (event.type !== "acp_update") return false;
  const update = (event.data as { update?: { _meta?: unknown } }).update;
  return (
    isRecord(update?._meta) &&
    isRecord(update._meta.opencode) &&
    Boolean(update._meta.opencode.child)
  );
}

export function collapseNestedAcpEvents(events: WorkerEvent[]): WorkerEvent[] {
  return events.filter((event) => !isNestedAcpUpdate(event));
}
