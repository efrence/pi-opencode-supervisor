import type { WorkerCapabilities, WorkerStatus } from "./capabilities.js";
import type { WorkerInstruction } from "./instructions.js";
import type { WorkerLaunchMetadata } from "./launch.js";
import type {
  WorkerArtifactRef,
  WorkerErrorInfo,
  WorkerResultInfo,
  WorkerUsageSummary,
  WorkerVerification,
} from "./outcome.js";
import type { PendingWorkerRequest } from "./requests.js";
import type { WorkerWorkspace } from "./workspace.js";

export interface WorkerEffectiveConfig {
  agent?: string;
  model?: string;
  effort?: string;
  providerPolicy?: import("./launch.js").ProviderPolicy;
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
