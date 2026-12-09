import type { WorkerInstruction } from "./instructions.js";
import type { PendingWorkerRequest, PendingRequestState } from "./requests.js";
import type { WorkerRecord } from "./record.js";

export const workerEventTypes = [
  "worker_registered",
  "worker_status_changed",
  "worker_patch",
  "worker_queued",
  "worker_started",
  "worker_idle",
  "worker_reopened",
  "acp_initialized",
  "acp_config_applied",
  "acp_config_update",
  "acp_session_started",
  "acp_update",
  "acp_prompt_finished",
  "acp_request_opened",
  "acp_request_closed",
  "approval_decision_intent",
  "approval_decision_dispatch",
  "instruction_queued",
  "instruction_dispatched",
  "instruction_completed",
  "instruction_failed",
  "instruction_cancelled",
  "instruction_invalidated",
  "worker_cancel_sent",
  "worker_completed",
  "worker_failed",
  "worker_cancelled",
  "worker_disconnected",
  "worker_reconciled",
  "worker_runtime_closed",
  "verification_started",
  "verification_completed",
] as const;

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
