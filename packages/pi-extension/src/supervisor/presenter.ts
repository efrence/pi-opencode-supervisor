import type { PendingWorkerRequest, WorkerRecord } from "../../vendor/core.mjs";

export function text(text: string, details?: unknown) {
  return { content: [{ type: "text" as const, text }], details };
}

export function compactRequest(request: PendingWorkerRequest) {
  return {
    requestId: request.requestId,
    kind: request.kind,
    state: request.state,
    summary: request.summary,
    nested: request.nested,
    authorityRevision: request.authorityRevision,
    requestRevision: request.requestRevision,
    operation: request.operation,
    options: request.options,
    details: request.details,
    invalidationReason: request.invalidationReason,
  };
}

export function compactWorker(worker: WorkerRecord) {
  return {
    workerId: worker.workerId,
    taskId: worker.taskId,
    parentTaskId: worker.parentTaskId,
    title: worker.title,
    status: worker.status,
    runtime: worker.launch.runtime,
    workspace: worker.workspace,
    acpSessionId: worker.acpSessionId,
    runtimeId: worker.runtimeId,
    lastActivityAt: worker.lastActivityAt,
    eventSequence: worker.eventSequence,
    usage: worker.usage,
    effectiveConfig: worker.effectiveConfig,
    verification: worker.verification,
    capabilities: worker.capabilities,
    instructions: worker.instructions.map((instruction) => ({
      instructionId: instruction.instructionId,
      status: instruction.status,
      deliveryPolicy: instruction.deliveryPolicy,
      createdAt: instruction.createdAt,
      stopReason: instruction.stopReason,
      error: instruction.error,
      invalidationReason: instruction.invalidationReason,
    })),
    pendingRequests: worker.pendingRequests.map(compactRequest),
    error: worker.error,
    result: worker.result,
    launch: {
      commandResolution: worker.launch.commandResolution,
      executableVersion: worker.launch.executableVersion,
      expectedVersion: worker.launch.expectedVersion,
      agent: worker.launch.agent,
      requestedModeAlias: worker.launch.requestedModeAlias,
      model: worker.launch.model,
      effort: worker.launch.effort,
      providerPolicy: worker.launch.providerPolicy,
      configFingerprint: worker.launch.configFingerprint,
      wireProtocolVersion: worker.launch.wireProtocolVersion,
      credentialKinds: worker.launch.credentialKinds,
      clientServices: worker.launch.clientServices,
      nestedDelegation: worker.launch.nestedDelegation,
    },
  };
}

export function formatWorker(worker: WorkerRecord): string {
  const pending = worker.pendingRequests.filter(
    (request) => request.state === "open" || request.state === "deciding",
  );
  const queued = worker.instructions.filter((instruction) => instruction.status === "queued");
  return [
    `workerId: ${worker.workerId}`,
    `status: ${worker.status}`,
    `runtime: OpenCode ${worker.launch.executableVersion ?? "unresolved"}`,
    worker.title ? `title: ${worker.title}` : undefined,
    `workspace: ${worker.workspace.path}`,
    worker.workspace.branch ? `branch: ${worker.workspace.branch}` : undefined,
    worker.acpSessionId ? `acpSessionId: ${worker.acpSessionId}` : undefined,
    `agent: ${worker.effectiveConfig?.agent ?? worker.launch.agent ?? "pi-supervised"}`,
    (worker.effectiveConfig?.model ?? worker.launch.model)
      ? `model: ${worker.effectiveConfig?.model ?? worker.launch.model}`
      : undefined,
    worker.launch.providerPolicy ? `providerPolicy: ${worker.launch.providerPolicy}` : undefined,
    `lastActivityAt: ${worker.lastActivityAt}`,
    queued.length ? `queuedInstructions: ${queued.length}` : undefined,
    pending.length
      ? `pending: ${pending.map((request) => `${request.kind}:${request.requestId}:${request.summary}`).join("; ")}`
      : undefined,
    worker.error ? `error: ${worker.error.message}` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
