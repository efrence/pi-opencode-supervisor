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

export const initialVerification = (at: string): WorkerVerification => ({
  state: "not_started",
  evidence: [],
  updatedAt: at,
});
