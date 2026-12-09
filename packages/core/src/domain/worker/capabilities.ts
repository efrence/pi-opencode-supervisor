export const workerStatuses = [
  "queued",
  "starting",
  "running",
  "idle",
  "waiting_permission",
  "waiting_input",
  "completed",
  "failed",
  "cancelled",
  "disconnected",
] as const;

export type WorkerStatus = (typeof workerStatuses)[number];

export const activeWorkerStatuses: ReadonlySet<WorkerStatus> = new Set([
  "queued",
  "starting",
  "running",
  "idle",
  "waiting_permission",
  "waiting_input",
]);

export const terminalWorkerStatuses: ReadonlySet<WorkerStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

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

export const unverifiedCapabilities = (): WorkerCapabilities => ({
  steering: "unverified",
  queuedSteering: "supported",
  cancellation: "unverified",
  continueSession: "unverified",
  resume: "unverified",
  close: "unverified",
  load: "unverified",
  list: "unverified",
  questions: "unverified",
  permissionRequests: "unverified",
  nestedSubagents: "unverified",
  usageReporting: "unverified",
  configUpdates: "unverified",
});
