import { appendFile, chmod, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { capJsonValue, errorInfo, isoNow, jsonClone, newId } from "../../shared/json.js";
import {
  activeWorkerStatuses,
  initialVerification,
  unverifiedCapabilities,
  type InstructionStatus,
  type PendingWorkerRequest,
  type WorkerEvent,
  type WorkerEventType,
  type WorkerInstruction,
  type WorkerRecord,
  type WorkerRegistrationInput,
  type WorkerSnapshot,
  type WorkerStatus,
  type WorkerVerification,
} from "../../domain/worker/types.js";

const eventEnvelopeSchema = z.looseObject({
  eventId: z.string().min(1),
  workerId: z.string().min(1),
  sequence: z.number().int().positive(),
  timestamp: z.string().min(1),
  type: z.string().min(1),
  data: z.unknown(),
});

const snapshotEnvelopeSchema = z.looseObject({
  version: z.literal(1),
  generatedAt: z.string(),
  workers: z.array(z.unknown()),
});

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

type EventListener = (event: WorkerEvent) => void;

export class WorkerStore {
  readonly directory: string;
  readonly eventsPath: string;
  readonly snapshotPath: string;
  readonly writerLockPath: string;
  private readonly maxEventsInMemoryPerWorker: number;
  private readonly maxAcpUpdateStringBytes: number;
  private readonly snapshotMinIntervalMs: number;
  private readonly snapshotEventThreshold: number;
  private readonly useWriterLock: boolean;
  private workers = new Map<string, WorkerRecord>();
  private events = new Map<string, WorkerEvent[]>();
  private listeners = new Set<EventListener>();
  private queue: Promise<void> = Promise.resolve();
  private initialized = false;
  private lastSnapshotError?: string;
  private lastSnapshotAt = 0;
  private eventsSinceSnapshot = 0;
  private lockHeld = false;

  constructor(options: WorkerStoreOptions) {
    this.directory = path.resolve(options.directory);
    this.eventsPath = path.join(this.directory, "events.jsonl");
    this.snapshotPath = path.join(this.directory, "snapshot.json");
    this.writerLockPath = path.join(this.directory, "writer.lock");
    this.maxEventsInMemoryPerWorker = options.maxEventsInMemoryPerWorker ?? 500;
    this.maxAcpUpdateStringBytes = options.maxAcpUpdateStringBytes ?? 8 * 1024;
    this.snapshotMinIntervalMs = options.snapshotMinIntervalMs ?? 2_000;
    this.snapshotEventThreshold = options.snapshotEventThreshold ?? 50;
    this.useWriterLock = options.writerLock ?? true;
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get snapshotError(): string | undefined {
    return this.lastSnapshotError;
  }

  async init(): Promise<WorkerStoreLoadReport> {
    return this.enqueue(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await chmod(this.directory, 0o700).catch(() => undefined);
      if (this.useWriterLock) await this.acquireWriterLock();
      await chmod(this.eventsPath, 0o600).catch(() => undefined);
      await chmod(this.snapshotPath, 0o600).catch(() => undefined);
      this.workers.clear();
      this.events.clear();
      this.lastSnapshotError = undefined;

      let snapshotWorkers = 0;
      try {
        const raw = await readFile(this.snapshotPath, "utf8");
        const parsed = snapshotEnvelopeSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          for (const value of parsed.data.workers) {
            if (!this.isWorkerRecord(value)) continue;
            const record = jsonClone(value);
            record.pendingRequests = Array.isArray(record.pendingRequests)
              ? record.pendingRequests
              : [];
            record.instructions = Array.isArray(record.instructions) ? record.instructions : [];
            record.artifacts = Array.isArray(record.artifacts) ? record.artifacts : [];
            record.launch.runtime ??= "opencode";
            record.verification ??= initialVerification(record.updatedAt ?? isoNow());
            this.workers.set(record.workerId, record);
            snapshotWorkers += 1;
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          this.lastSnapshotError = errorInfo(error).message;
        }
      }

      let eventsRead = 0;
      let invalidLines = 0;
      try {
        const raw = await readFile(this.eventsPath, "utf8");
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const parsed = eventEnvelopeSchema.safeParse(JSON.parse(line));
            if (!parsed.success) {
              invalidLines += 1;
              continue;
            }
            const event = parsed.data as WorkerEvent;
            eventsRead += 1;
            this.rememberEvent(event);
            this.applyEvent(event);
          } catch {
            invalidLines += 1;
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }

      for (const [workerId, workerEvents] of this.events) {
        const worker = this.workers.get(workerId);
        if (!worker) continue;
        worker.eventSequence = workerEvents.reduce(
          (max, event) => Math.max(max, event.sequence),
          worker.eventSequence,
        );
      }

      this.initialized = true;
      await this.writeSnapshot().catch((error) => {
        this.lastSnapshotError = errorInfo(error).message;
      });
      return {
        directory: this.directory,
        eventsRead,
        invalidLines,
        workers: Math.max(snapshotWorkers, this.workers.size),
        writerLockPath: this.useWriterLock ? this.writerLockPath : undefined,
      };
    });
  }

  async close(): Promise<void> {
    return this.enqueue(async () => {
      await this.writeSnapshot().catch((error) => {
        this.lastSnapshotError = errorInfo(error).message;
      });
      await this.releaseWriterLock();
    });
  }

  async registerWorker(input: WorkerRegistrationInput): Promise<WorkerRecord> {
    return this.enqueue(async () => {
      const now = isoNow();
      const workerId = newId("wrk");
      const taskId = input.taskId ?? newId("task");
      const record: WorkerRecord = {
        workerId,
        taskId,
        parentTaskId: input.parentTaskId,
        piSessionId: input.piSessionId,
        title: input.title,
        prompt: input.prompt,
        workspace: jsonClone(input.workspace),
        status: "queued",
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
        eventSequence: 0,
        pendingRequests: [],
        instructions: [],
        capabilities: unverifiedCapabilities(),
        launch: jsonClone(input.launch),
        artifacts: [],
        verification: initialVerification(now),
        metadata: input.metadata ? jsonClone(input.metadata) : undefined,
      };
      await this.appendEventLocked(workerId, "worker_registered", { record });
      const stored = this.workers.get(workerId);
      if (!stored) throw new Error(`worker ${workerId} was not materialized`);
      return jsonClone(stored);
    });
  }

  getWorker(workerId: string): WorkerRecord | undefined {
    const worker = this.workers.get(workerId);
    return worker ? jsonClone(worker) : undefined;
  }

  listWorkers(
    filter: { status?: WorkerStatus | WorkerStatus[]; activeOnly?: boolean } = {},
  ): WorkerRecord[] {
    const statuses =
      filter.status === undefined
        ? undefined
        : Array.isArray(filter.status)
          ? new Set(filter.status)
          : new Set([filter.status]);
    return [...this.workers.values()]
      .filter((worker) => {
        if (statuses && !statuses.has(worker.status)) return false;
        if (filter.activeOnly && !activeWorkerStatuses.has(worker.status)) return false;
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((worker) => jsonClone(worker));
  }

  getEvents(
    workerId: string,
    options: { sinceSequence?: number; limit?: number } = {},
  ): WorkerEvent[] {
    const since = options.sinceSequence ?? 0;
    const limit = options.limit ?? 100;
    return (this.events.get(workerId) ?? [])
      .filter((event) => event.sequence > since)
      .slice(-limit)
      .map((event) => jsonClone(event));
  }

  async patchWorker(
    workerId: string,
    patch: Partial<WorkerRecord>,
    data: Record<string, unknown> = {},
  ): Promise<WorkerRecord> {
    return this.enqueue(async () => {
      this.requireWorker(workerId);
      await this.appendEventLocked(workerId, "worker_patch", { patch: jsonClone(patch), ...data });
      return jsonClone(this.requireWorker(workerId));
    });
  }

  async setStatus(workerId: string, to: WorkerStatus, reason?: string): Promise<WorkerRecord> {
    return this.enqueue(async () => {
      const worker = this.requireWorker(workerId);
      if (worker.status === to) return jsonClone(worker);
      await this.appendEventLocked(workerId, "worker_status_changed", {
        from: worker.status,
        to,
        reason,
      });
      return this.requireWorker(workerId);
    });
  }

  async openRequest(
    workerId: string,
    request: Omit<PendingWorkerRequest, "state" | "createdAt" | "updatedAt" | "requestRevision">,
  ): Promise<PendingWorkerRequest> {
    return this.enqueue(async () => {
      this.requireWorker(workerId);
      const now = isoNow();
      const pending: PendingWorkerRequest = {
        ...jsonClone(request),
        state: "open",
        requestRevision: 1,
        createdAt: now,
        updatedAt: now,
      };
      await this.appendEventLocked(workerId, "acp_request_opened", { request: pending });
      return jsonClone(pending);
    });
  }

  /** Atomically moves one open request into `deciding` and journals the intent
   * before any RPC resolver is invoked. This method is the race boundary for
   * decisions coming from the Pi model and the TUI. */
  async beginRequestDecision(input: {
    workerId: string;
    requestId: string;
    runtimeId: string;
    acpSessionId?: string;
    authorityRevision: number;
    decision: unknown;
    source: "model" | "tui" | "reconcile" | "system";
  }): Promise<PendingWorkerRequest> {
    return this.enqueue(async () => {
      const worker = this.requireWorker(input.workerId);
      const pending = worker.pendingRequests.find(
        (request) => request.requestId === input.requestId,
      );
      if (!pending || pending.state !== "open") {
        throw new Error(`request ${input.requestId} is already resolved or stale`);
      }
      if (pending.runtimeId !== input.runtimeId) {
        throw new Error(`request ${input.requestId} belongs to a previous runtime generation`);
      }
      if (
        input.acpSessionId !== undefined &&
        pending.acpSessionId &&
        pending.acpSessionId !== input.acpSessionId
      ) {
        throw new Error(`request ${input.requestId} belongs to a different ACP session`);
      }
      if (pending.authorityRevision !== input.authorityRevision) {
        throw new Error(
          `request ${input.requestId} was opened under a different authority revision`,
        );
      }
      await this.appendEventLocked(input.workerId, "approval_decision_intent", {
        requestId: input.requestId,
        runtimeId: input.runtimeId,
        acpSessionId: input.acpSessionId,
        authorityRevision: input.authorityRevision,
        decision: jsonClone(input.decision),
        source: input.source,
      });
      const updated = this.requireWorker(input.workerId).pendingRequests.find(
        (request) => request.requestId === input.requestId,
      );
      if (!updated) throw new Error(`request ${input.requestId} disappeared while deciding`);
      return jsonClone(updated);
    });
  }

  async recordDecisionDispatch(input: {
    workerId: string;
    requestId: string;
    ok: boolean;
    transport: "acp";
    error?: unknown;
  }): Promise<void> {
    await this.recordEvent(input.workerId, "approval_decision_dispatch", {
      requestId: input.requestId,
      ok: input.ok,
      transport: input.transport,
      error: input.error ? errorInfo(input.error) : undefined,
    });
  }

  async closeRequest(
    workerId: string,
    requestId: string,
    state: Exclude<PendingWorkerRequest["state"], "open" | "deciding">,
    response?: unknown,
    invalidationReason?: string,
  ): Promise<void> {
    return this.enqueue(async () => {
      this.requireWorker(workerId);
      await this.appendEventLocked(workerId, "acp_request_closed", {
        requestId,
        state,
        response,
        invalidationReason,
      });
    });
  }

  async recordEvent(workerId: string, type: WorkerEventType, data: unknown): Promise<void> {
    return this.enqueue(async () => {
      this.requireWorker(workerId);
      await this.appendEventLocked(workerId, type, data);
    });
  }

  async appendAcpUpdate(workerId: string, notification: unknown): Promise<void> {
    return this.enqueue(async () => {
      this.requireWorker(workerId);
      const before = JSON.stringify(notification);
      const capped = capJsonValue(notification, this.maxAcpUpdateStringBytes);
      const truncated = before.length > JSON.stringify(capped).length;
      await this.appendEventLocked(workerId, "acp_update", {
        notification: capped,
        update: (capped as { update?: unknown }).update,
        truncated,
      });
    });
  }

  async markDisconnected(workerId: string, reason: string): Promise<WorkerRecord> {
    return this.enqueue(async () => {
      this.requireWorker(workerId);
      await this.appendEventLocked(workerId, "worker_disconnected", { reason });
      return jsonClone(this.requireWorker(workerId));
    });
  }

  async invalidateInstruction(
    workerId: string,
    instructionId: string,
    reason: string,
  ): Promise<void> {
    await this.recordEvent(workerId, "instruction_invalidated", { instructionId, reason });
  }

  async updateVerification(
    workerId: string,
    verification: Omit<WorkerVerification, "updatedAt">,
  ): Promise<void> {
    const type =
      verification.state === "pending" ? "verification_started" : "verification_completed";
    await this.recordEvent(workerId, type, { verification });
  }

  private async appendEventLocked(
    workerId: string,
    type: WorkerEventType,
    data: unknown,
  ): Promise<WorkerEvent> {
    const existing = this.workers.get(workerId);
    const nextSequence = (existing?.eventSequence ?? 0) + 1;
    const event: WorkerEvent = {
      eventId: newId("evt"),
      workerId,
      sequence: nextSequence,
      timestamp: isoNow(),
      type,
      data: jsonClone(data),
    };
    await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    this.rememberEvent(event);
    this.applyEvent(event);
    for (const listener of this.listeners) listener(jsonClone(event));
    this.eventsSinceSnapshot += 1;
    await this.maybeWriteSnapshot().catch((error) => {
      this.lastSnapshotError = errorInfo(error).message;
    });
    return jsonClone(event);
  }

  private rememberEvent(event: WorkerEvent): void {
    const list = this.events.get(event.workerId) ?? [];
    list.push(event);
    if (list.length > this.maxEventsInMemoryPerWorker) {
      list.splice(0, list.length - this.maxEventsInMemoryPerWorker);
    }
    list.sort((a, b) => a.sequence - b.sequence);
    this.events.set(event.workerId, list);
  }

  private applyEvent(event: WorkerEvent): void {
    const now = event.timestamp;
    if (event.type === "worker_registered") {
      const record = (event.data as { record?: WorkerRecord }).record;
      if (record && this.isWorkerRecord(record)) {
        const materialized = jsonClone(record);
        materialized.eventSequence = Math.max(materialized.eventSequence, event.sequence);
        materialized.updatedAt = event.timestamp;
        materialized.launch.runtime ??= "opencode";
        materialized.verification ??= initialVerification(event.timestamp);
        materialized.instructions ??= [];
        this.workers.set(event.workerId, materialized);
      }
      return;
    }

    const worker = this.workers.get(event.workerId);
    if (!worker) return;
    worker.eventSequence = Math.max(worker.eventSequence, event.sequence);
    worker.updatedAt = now;

    switch (event.type) {
      case "worker_status_changed": {
        const data = event.data as { to?: WorkerStatus };
        if (data.to) worker.status = data.to;
        worker.lastActivityAt = now;
        break;
      }
      case "worker_patch": {
        const patch = (event.data as { patch?: Partial<WorkerRecord> }).patch;
        if (patch) Object.assign(worker, jsonClone(patch));
        break;
      }
      case "worker_queued":
      case "worker_started":
      case "worker_idle":
      case "worker_reopened":
      case "acp_initialized":
      case "worker_cancel_sent":
      case "worker_runtime_closed":
      case "acp_config_applied":
        worker.lastActivityAt = now;
        break;
      case "acp_config_update": {
        const data = event.data as { configOptions?: unknown };
        worker.effectiveConfig = {
          ...(worker.effectiveConfig ?? { updatedAt: now }),
          configOptions: data.configOptions,
          updatedAt: now,
        };
        worker.capabilities.configUpdates = "supported";
        worker.lastActivityAt = now;
        break;
      }
      case "acp_session_started": {
        const data = event.data as { acpSessionId?: string; configOptions?: unknown };
        if (data.acpSessionId) worker.acpSessionId = data.acpSessionId;
        worker.status = "running";
        worker.effectiveConfig = {
          ...(worker.effectiveConfig ?? { updatedAt: now }),
          configOptions: data.configOptions,
          updatedAt: now,
        };
        worker.lastActivityAt = now;
        break;
      }
      case "acp_update": {
        worker.lastActivityAt = now;
        const data = event.data as {
          update?: {
            sessionUpdate?: string;
            locations?: Array<{ path?: string }>;
            title?: string;
            used?: number;
            size?: number;
            cost?: { amount?: number; currency?: string; scope?: string };
            configOptions?: unknown;
            _meta?: Record<string, unknown> | null;
          };
        };
        const update = data.update;
        if (update?.locations) {
          for (const location of update.locations) {
            if (!location.path) continue;
            if (!worker.artifacts.some((artifact) => artifact.path === location.path)) {
              worker.artifacts.push({ type: "file", path: location.path, label: update.title });
            }
          }
        }
        if (update?.sessionUpdate === "usage_update") {
          worker.usage = {
            contextTokens: update.used,
            contextWindow: update.size,
            costAmount: update.cost?.amount,
            costCurrency: update.cost?.currency,
            scope: "unknown",
            updatedAt: now,
          };
          worker.capabilities.usageReporting = "supported";
        }
        if (update?.sessionUpdate === "config_option_update") {
          worker.effectiveConfig = {
            ...(worker.effectiveConfig ?? { updatedAt: now }),
            configOptions: update.configOptions,
            updatedAt: now,
          };
          worker.capabilities.configUpdates = "supported";
        }
        if (hasOpenCodeChildMeta(update?._meta)) worker.capabilities.nestedSubagents = "supported";
        break;
      }
      case "acp_prompt_finished":
        worker.lastActivityAt = now;
        break;
      case "acp_request_opened": {
        const request = (event.data as { request?: PendingWorkerRequest }).request;
        if (request) {
          worker.pendingRequests = worker.pendingRequests.filter(
            (pending) => pending.requestId !== request.requestId,
          );
          worker.pendingRequests.push(jsonClone(request));
          worker.status = request.kind === "permission" ? "waiting_permission" : "waiting_input";
          worker.capabilities[request.kind === "permission" ? "permissionRequests" : "questions"] =
            "supported";
        }
        worker.lastActivityAt = now;
        break;
      }
      case "approval_decision_intent": {
        const data = event.data as { requestId?: string };
        const pending = worker.pendingRequests.find(
          (request) => request.requestId === data.requestId,
        );
        if (pending && pending.state === "open") {
          pending.state = "deciding";
          pending.updatedAt = now;
        }
        worker.lastActivityAt = now;
        break;
      }
      case "approval_decision_dispatch":
        worker.lastActivityAt = now;
        break;
      case "acp_request_closed": {
        const data = event.data as {
          requestId?: string;
          state?: PendingWorkerRequest["state"];
          response?: unknown;
          invalidationReason?: string;
        };
        const pending = worker.pendingRequests.find(
          (request) => request.requestId === data.requestId,
        );
        if (pending && data.state) {
          pending.state = data.state;
          pending.updatedAt = now;
          pending.response = data.response;
          pending.invalidationReason = data.invalidationReason;
        }
        const hasOpen = worker.pendingRequests.some(
          (request) => request.state === "open" || request.state === "deciding",
        );
        if (
          !hasOpen &&
          (worker.status === "waiting_permission" || worker.status === "waiting_input")
        ) {
          worker.status = "running";
        }
        worker.lastActivityAt = now;
        break;
      }
      case "instruction_queued": {
        const instruction = (event.data as { instruction?: WorkerInstruction }).instruction;
        if (instruction) {
          worker.instructions = worker.instructions.filter(
            (item) => item.instructionId !== instruction.instructionId,
          );
          worker.instructions.push(jsonClone(instruction));
          if (worker.status === "idle") worker.status = "running";
        }
        worker.lastActivityAt = now;
        break;
      }
      case "instruction_dispatched":
      case "instruction_completed":
      case "instruction_failed":
      case "instruction_cancelled":
      case "instruction_invalidated": {
        this.applyInstructionEvent(worker, event);
        worker.lastActivityAt = now;
        break;
      }
      case "worker_completed": {
        const data = event.data as { result?: WorkerRecord["result"] };
        worker.status = "completed";
        worker.result = data.result;
        worker.error = undefined;
        worker.lastActivityAt = now;
        break;
      }
      case "worker_failed": {
        const data = event.data as { error?: WorkerRecord["error"] };
        worker.status = "failed";
        worker.error = data.error;
        worker.lastActivityAt = now;
        break;
      }
      case "worker_cancelled":
        worker.status = "cancelled";
        worker.lastActivityAt = now;
        break;
      case "worker_disconnected": {
        const data = event.data as { reason?: string };
        if (activeWorkerStatuses.has(worker.status)) worker.status = "disconnected";
        worker.error = { message: data.reason ?? "worker disconnected", at: now };
        for (const pending of worker.pendingRequests) {
          if (pending.state === "open" || pending.state === "deciding") {
            pending.state = "invalidated";
            pending.updatedAt = now;
            pending.invalidationReason = data.reason ?? "worker disconnected";
          }
        }
        for (const instruction of worker.instructions) {
          if (instruction.status === "queued" || instruction.status === "dispatching") {
            instruction.status = "invalidated";
            instruction.updatedAt = now;
            instruction.invalidationReason = data.reason ?? "worker disconnected";
          }
        }
        worker.lastActivityAt = now;
        break;
      }
      case "worker_reconciled":
        worker.lastActivityAt = now;
        break;
      case "verification_started":
      case "verification_completed": {
        const verification = (
          event.data as { verification?: Omit<WorkerVerification, "updatedAt"> }
        ).verification;
        if (verification) {
          worker.verification = { ...jsonClone(verification), updatedAt: now };
        }
        worker.lastActivityAt = now;
        break;
      }
    }
  }

  private applyInstructionEvent(worker: WorkerRecord, event: WorkerEvent): void {
    const data = event.data as {
      instructionId?: string;
      runtimeId?: string;
      acpSessionId?: string;
      stopReason?: string;
      resultText?: string;
      error?: { message: string; code?: string | number };
      reason?: string;
    };
    if (!data.instructionId) return;
    const instruction = worker.instructions.find(
      (item) => item.instructionId === data.instructionId,
    );
    if (!instruction) return;
    const now = event.timestamp;
    instruction.updatedAt = now;
    if (data.runtimeId) instruction.runtimeId = data.runtimeId;
    if (data.acpSessionId) instruction.acpSessionId = data.acpSessionId;

    const status: InstructionStatus | undefined =
      event.type === "instruction_dispatched"
        ? "dispatching"
        : event.type === "instruction_completed"
          ? "completed"
          : event.type === "instruction_failed"
            ? "failed"
            : event.type === "instruction_cancelled"
              ? "cancelled"
              : "invalidated";
    instruction.status = status;
    if (event.type === "instruction_dispatched") instruction.dispatchedAt = now;
    if (status === "completed" || status === "failed" || status === "cancelled") {
      instruction.completedAt = now;
    }
    if (data.stopReason) instruction.stopReason = data.stopReason;
    if (data.resultText !== undefined) instruction.resultText = data.resultText;
    if (data.error) instruction.error = data.error;
    if (data.reason) instruction.invalidationReason = data.reason;
    if (event.type === "instruction_completed") {
      worker.result = {
        instructionId: instruction.instructionId,
        stopReason: data.stopReason,
        text: data.resultText,
        completedAt: now,
        partial: true,
      };
    }
  }

  private requireWorker(workerId: string): WorkerRecord {
    const worker = this.workers.get(workerId);
    if (!worker) throw new Error(`unknown worker: ${workerId}`);
    return worker;
  }

  private isWorkerRecord(value: unknown): value is WorkerRecord {
    if (typeof value !== "object" || value === null) return false;
    const record = value as Partial<WorkerRecord>;
    return (
      typeof record.workerId === "string" &&
      typeof record.taskId === "string" &&
      typeof record.prompt === "string" &&
      typeof record.status === "string" &&
      typeof record.launch === "object"
    );
  }

  private async maybeWriteSnapshot(force = false): Promise<void> {
    if (!this.initialized) return;
    const due =
      force ||
      this.eventsSinceSnapshot >= this.snapshotEventThreshold ||
      Date.now() - this.lastSnapshotAt >= this.snapshotMinIntervalMs;
    if (!due) return;
    await this.writeSnapshot();
  }

  private async writeSnapshot(): Promise<void> {
    if (!this.initialized) return;
    const snapshot: WorkerSnapshot = {
      version: 1,
      generatedAt: isoNow(),
      workers: [...this.workers.values()].map((worker) => jsonClone(worker)),
    };
    const temporary = `${this.snapshotPath}.tmp`;
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, this.snapshotPath);
    await chmod(this.snapshotPath, 0o600).catch(() => undefined);
    this.lastSnapshotAt = Date.now();
    this.eventsSinceSnapshot = 0;
  }

  private async acquireWriterLock(): Promise<void> {
    if (this.lockHeld) return;
    const payload = `${JSON.stringify({ pid: process.pid, createdAt: isoNow() })}\n`;
    try {
      const handle = await open(this.writerLockPath, "wx", 0o600);
      await handle.writeFile(payload, "utf8");
      await handle.close();
      this.lockHeld = true;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }

    const existing = await readFile(this.writerLockPath, "utf8").catch(() => "");
    let lockPid: unknown;
    try {
      lockPid = (JSON.parse(existing || "{}") as { pid?: unknown }).pid;
    } catch {
      lockPid = undefined;
    }
    const pid = Number(lockPid);
    const alive = Number.isInteger(pid) && pid > 0 && isProcessAlive(pid);
    if (alive) {
      throw new Error(
        `another Pi supervisor process (pid ${pid}) owns the worker store at ${this.directory}`,
      );
    }
    await rm(this.writerLockPath, { force: true });
    const handle = await open(this.writerLockPath, "wx", 0o600);
    await handle.writeFile(payload, "utf8");
    await handle.close();
    this.lockHeld = true;
  }

  private async releaseWriterLock(): Promise<void> {
    if (!this.lockHeld) return;
    this.lockHeld = false;
    await rm(this.writerLockPath, { force: true }).catch(() => undefined);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function isProcessAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function hasOpenCodeChildMeta(meta: Record<string, unknown> | null | undefined): boolean {
  if (!meta) return false;
  if (meta["opencode/child-session-updates"] === true) return true;
  const opencode = meta.opencode;
  return Boolean(
    opencode &&
    typeof opencode === "object" &&
    ((opencode as Record<string, unknown>).childSessionId ||
      (opencode as Record<string, unknown>).child),
  );
}
