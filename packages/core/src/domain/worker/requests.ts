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
