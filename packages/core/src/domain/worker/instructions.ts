export type InstructionDeliveryPolicy = "enqueue" | "interrupt-and-follow-up";

export type InstructionStatus =
  | "queued"
  | "dispatching"
  | "completed"
  | "failed"
  | "cancelled"
  | "invalidated";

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
