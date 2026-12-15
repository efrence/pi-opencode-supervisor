import path from "node:path";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SpawnWorkerInput, WorkerVerification } from "../../vendor/core.mjs";
import { providerPolicyFromSettings, workerEnvFileDefaults } from "./environment.js";
import { compactRequest, compactWorker, formatWorker, text } from "./presenter.js";
import { registeredToolName, type ToolPrefix } from "../coexistence.js";
import type { SupervisorRuntime } from "./runtime.js";

function requireWorker<T>(worker: T | undefined, workerId: string): T {
  if (!worker) throw new Error(`unknown worker: ${workerId}`);
  return worker;
}

/** Pi tools are thin adapters over core worker use cases. They expose control,
 * not raw ACP traffic or secret-bearing runtime configuration. */
export function registerWorkerTools(
  pi: ExtensionAPI,
  runtime: SupervisorRuntime,
  prefix: ToolPrefix,
): void {
  const name = (base: string) => registeredToolName(prefix, base);
  pi.registerTool(
    defineTool({
      name: name("worker_spawn"),
      label: "Spawn OpenCode Worker",
      description:
        "Start or enqueue an independent OpenCode worker through `opencode acp`. Returns promptly with a stable worker ID; detailed activity never enters supervisor context automatically.",
      promptSnippet: "Delegate implementation work to an independent OpenCode worker",
      promptGuidelines: [
        `Use ${prefix}worker_spawn for independent implementation tasks that benefit from OpenCode.`,
        "Write self-contained prompts with acceptance criteria, relevant paths, and constraints.",
        "Use the default isolated git worktree whenever the worker edits a repository.",
        "The default pi-supervised agent asks before edits, shell commands, external directories, and network access.",
        `Do not request bypass behavior. If approval is needed, wait for ${prefix}worker_request and use ${prefix}worker_respond deliberately.`,
        "After a successful spawn, end the turn or do independent work. Notifications wake the supervisor; do not poll or sleep.",
        "`agent` selects an advertised OpenCode primary agent; it is not a permission escalation control.",
        "Omit model/effort unless requested; unsupported values fail instead of being silently reinterpreted.",
        "By default workers use OpenCode Go models only (Pi setting opencodeSupervisor.providerPolicy). If a spawn omits model, a non-Go session default is corrected to a Go model; an explicit non-Go model is rejected. Change that Pi setting to zen-api-only or both to use other providers.",
      ],
      parameters: Type.Object({
        prompt: Type.String({ description: "Complete self-contained task prompt for the worker." }),
        title: Type.Optional(Type.String()),
        taskId: Type.Optional(Type.String()),
        parentTaskId: Type.Optional(Type.String()),
        cwd: Type.Optional(Type.String()),
        repoRoot: Type.Optional(Type.String()),
        workspacePolicy: Type.Optional(
          Type.Union([Type.Literal("existing"), Type.Literal("git-worktree")]),
        ),
        baseRef: Type.Optional(Type.String()),
        agent: Type.Optional(
          Type.String({
            description:
              "OpenCode primary agent to select. Default: pi-supervised. This is agent selection, not permission escalation.",
          }),
        ),
        model: Type.Optional(
          Type.String({ description: "Exact model value advertised by OpenCode." }),
        ),
        effort: Type.Optional(
          Type.String({ description: "Exact effort/thinking value advertised by OpenCode." }),
        ),
      }),
      annotations: { openWorldHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        const input: SpawnWorkerInput = {
          prompt: params.prompt,
          title: params.title,
          taskId: params.taskId,
          parentTaskId: params.parentTaskId,
          cwd: params.cwd ? path.resolve(ctx.cwd, params.cwd) : ctx.cwd,
          repoRoot: params.repoRoot ? path.resolve(ctx.cwd, params.repoRoot) : undefined,
          workspacePolicy: params.workspacePolicy ?? "git-worktree",
          baseRef: params.baseRef,
          piSessionId: ctx.sessionManager.getSessionId?.(),
          launch: {
            runtime: "opencode",
            agent: params.agent,
            model: params.model,
            effort: params.effort,
            env: workerEnvFileDefaults(ctx),
            nestedDelegation: "disabled",
            clientServices: "minimal",
            providerPolicy: providerPolicyFromSettings(pi.getSettings()),
          },
        };
        const worker = await manager.spawnWorker(input);
        return text(
          `Worker queued or started.\n${formatWorker(worker)}\n\nUse ${prefix}worker_status, ${prefix}worker_result, or bounded ${prefix}worker_activity with this workerId.`,
          compactWorker(worker),
        );
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_list"),
      label: "List OpenCode Workers",
      description:
        "List recorded OpenCode workers with compact status, workspace, verification and pending request summaries.",
      promptSnippet: "List OpenCode workers",
      parameters: Type.Object({
        active_only: Type.Optional(Type.Boolean()),
        status: Type.Optional(Type.String()),
      }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        const workers = manager.listWorkers({
          activeOnly: params.active_only,
          status: params.status as never,
        });
        return text(
          workers.length
            ? workers.map((worker) => formatWorker(worker)).join("\n\n---\n\n")
            : "No OpenCode workers recorded.",
          { workers: workers.map(compactWorker) },
        );
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_status"),
      label: "OpenCode Worker Status",
      description:
        "Get truthful worker status, requested/effective model and agent values, serial instruction queue state, capability support, verification state, workspace and bounded pending request summaries.",
      promptSnippet: "Inspect an OpenCode worker status",
      parameters: Type.Object({ worker_id: Type.String() }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        const worker = requireWorker(manager.getWorker(params.worker_id), params.worker_id);
        return text(formatWorker(worker), compactWorker(worker));
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_result"),
      label: "OpenCode Worker Result",
      description:
        "Get the latest completed instruction result, terminal worker state, verification state and error details for one worker.",
      promptSnippet: "Read an OpenCode worker result",
      parameters: Type.Object({ worker_id: Type.String() }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        const worker = requireWorker(manager.getWorker(params.worker_id), params.worker_id);
        const details = compactWorker(worker);
        return text(
          worker.result?.text ??
            `Worker ${worker.workerId} has status ${worker.status}${worker.error ? `: ${worker.error.message}` : ""}`,
          details,
        );
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_activity"),
      label: "OpenCode Worker Activity",
      description:
        "Read bounded journaled worker activity. Use since_sequence for incremental inspection. Nested subagent updates are collapsed by default because OpenCode nested delegation is normally disabled.",
      promptSnippet: "Inspect bounded OpenCode worker activity",
      parameters: Type.Object({
        worker_id: Type.String(),
        since_sequence: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
        include_nested: Type.Optional(Type.Boolean()),
      }),
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        requireWorker(manager.getWorker(params.worker_id), params.worker_id);
        const activity = manager.workerActivity(params.worker_id, {
          sinceSequence: params.since_sequence,
          limit: Math.min(params.limit ?? 100, 500),
          collapseNested: params.include_nested !== true,
        });
        const rendered = activity.events
          .map(
            (event) =>
              `#${event.sequence} ${event.timestamp} ${event.type} ${JSON.stringify(event.data).slice(0, 1200)}`,
          )
          .join("\n\n");
        return text(rendered || "No new activity.", {
          workerId: params.worker_id,
          latestSequence: activity.latestSequence,
          truncated: activity.truncated,
          collapsedNestedCount: activity.collapsedNestedCount,
          events: activity.events,
        });
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_steer"),
      label: "Steer OpenCode Worker",
      description:
        "Queue additional guidance for a running or idle OpenCode worker. By default this returns a truthful queued receipt and the prompt is sent only after the active prompt settles. interrupt=true is a separate explicit cancellation-and-follow-up action.",
      promptSnippet: "Queue steering guidance for an OpenCode worker",
      promptGuidelines: [
        "Prefer normal queued steering; it is safe and does not overlap ACP prompts.",
        "Use interrupt=true only when the user or task explicitly requires stopping the active prompt now.",
      ],
      parameters: Type.Object({
        worker_id: Type.String(),
        text: Type.String(),
        interrupt: Type.Optional(Type.Boolean()),
      }),
      annotations: { openWorldHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        const receipt = await manager.steerWorker(
          params.worker_id,
          params.text,
          params.interrupt ? "interrupt-and-follow-up" : "enqueue",
        );
        return text(
          `${receipt.message}\ninstructionId: ${receipt.instructionId}\nposition: ${receipt.position ?? 1}\ndelivery: ${receipt.delivery}`,
          receipt,
        );
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_cancel"),
      label: "Cancel OpenCode Worker",
      description:
        "Cancel the worker. Cancellation is non-resumable in the MVP, invalidates pending requests, clears unsent queued instructions by default, and does not delete the journal or worktree.",
      promptSnippet: "Cancel an OpenCode worker",
      parameters: Type.Object({ worker_id: Type.String() }),
      annotations: { destructiveHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        await manager.cancelWorker(params.worker_id);
        return text(`Cancellation sent for worker ${params.worker_id}.`);
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_request"),
      label: "Inspect Worker Request",
      description:
        "Inspect a live permission or input request before deciding. Returns structured operation details when available: command, cwd, resources, paths, diff preview, raw ACP details, offered options, runtime/session/revision and staleness metadata. Inspection is mandatory before approval.",
      promptSnippet: "Inspect the exact pending worker request before deciding",
      parameters: Type.Object({ worker_id: Type.String(), request_id: Type.String() }),
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        requireWorker(manager.getWorker(params.worker_id), params.worker_id);
        const request = manager.inspectRequest(params.worker_id, params.request_id);
        if (!request) throw new Error(`unknown or stale request: ${params.request_id}`);
        const operation = request.operation;
        return text(
          [
            `requestId: ${request.requestId}`,
            `kind: ${request.kind}`,
            `state: ${request.state}`,
            `summary: ${request.summary}`,
            operation?.action ? `action: ${operation.action}` : undefined,
            operation?.toolName ? `tool: ${operation.toolName}` : undefined,
            operation?.command ? `command: ${operation.command}` : undefined,
            operation?.cwd ? `cwd: ${operation.cwd}` : undefined,
            operation?.paths?.length ? `paths: ${operation.paths.join(", ")}` : undefined,
            operation?.resources?.length
              ? `resources: ${operation.resources.join(", ")}`
              : undefined,
            `materialScopeKnown: ${operation?.materialScopeKnown ?? false}`,
            request.options?.length
              ? `options:\n${request.options.map((option) => `- ${option.optionId}: ${option.name}${option.kind ? ` (${option.kind})` : ""}`).join("\n")}`
              : undefined,
            `runtimeId: ${request.runtimeId}`,
            `authorityRevision: ${request.authorityRevision}`,
            `requestRevision: ${request.requestRevision}`,
          ]
            .filter(Boolean)
            .join("\n"),
          compactRequest(request),
        );
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_respond"),
      label: "Respond To Worker Permission",
      description: `Respond to exactly one live OpenCode permission request using an option that the runtime actually offered. Always call ${prefix}worker_request first. Persistent/always options require explicit user authority and are rejected otherwise. Stale or already answered requests fail.`,
      promptSnippet: "Answer a worker permission request after inspecting it",
      promptGuidelines: [
        `Call ${prefix}worker_request for the exact worker_id/request_id first.`,
        "Only choose an optionId listed as offered by that live request.",
        "Prefer one-time approval. Do not select always/persistent options unless the user explicitly authorized persistent approval.",
        "If the request material scope is unknown, do not approve; cancel it and steer the worker with more constrained instructions.",
      ],
      parameters: Type.Object({
        worker_id: Type.String(),
        request_id: Type.String(),
        option_id: Type.Optional(Type.String()),
        cancel: Type.Optional(Type.Boolean()),
        allow_persistent: Type.Optional(Type.Boolean()),
      }),
      annotations: { destructiveHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        if (params.cancel) {
          await manager.cancelPermission(params.worker_id, params.request_id);
          return text(`Permission request ${params.request_id} cancelled.`);
        }
        if (!params.option_id) throw new Error("option_id is required unless cancel=true");
        await manager.respondPermission(params.worker_id, params.request_id, params.option_id, {
          allowPersistent: params.allow_persistent,
        });
        return text(`Permission request ${params.request_id} answered with ${params.option_id}.`);
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_answer"),
      label: "Answer Worker Input",
      description: `Answer, decline or cancel a live structured input/elicitation request after inspecting it with ${prefix}worker_request.`,
      promptSnippet: "Answer a structured worker input request",
      parameters: Type.Object({
        worker_id: Type.String(),
        request_id: Type.String(),
        action: Type.Union([
          Type.Literal("accept"),
          Type.Literal("decline"),
          Type.Literal("cancel"),
        ]),
        content: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        await manager.respondElicitation(params.worker_id, params.request_id, {
          action: params.action,
          content: params.content,
        } as never);
        return text(`Input request ${params.request_id} answered with ${params.action}.`);
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_set_mode"),
      label: "Select OpenCode Agent",
      description:
        "Select a live worker's OpenCode primary agent through session/set_mode or the advertised agent/mode config option. Compatibility name only: OpenCode modes are primary-agent selections, not a permission mode or permission escalation mechanism.",
      promptSnippet: "Select an advertised OpenCode primary agent for a worker",
      parameters: Type.Object({ worker_id: Type.String(), mode: Type.String() }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        await manager.setSessionAgent(params.worker_id, params.mode);
        return text(
          `OpenCode agent selection ${params.mode} applied to worker ${params.worker_id}.`,
        );
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_verify"),
      label: "Record Worker Verification",
      description:
        "Record Pi's independent verification judgment after inspecting the worker worktree/diff or running independent checks outside worker control. This records evidence; it does not execute arbitrary commands.",
      promptSnippet: "Record independent verification evidence for a worker",
      parameters: Type.Object({
        worker_id: Type.String(),
        state: Type.Union([
          Type.Literal("verified"),
          Type.Literal("failed"),
          Type.Literal("inconclusive"),
        ]),
        summary: Type.String(),
        checks: Type.Optional(
          Type.Array(
            Type.Object({
              name: Type.String(),
              status: Type.Union([
                Type.Literal("passed"),
                Type.Literal("failed"),
                Type.Literal("inconclusive"),
                Type.Literal("info"),
              ]),
              summary: Type.Optional(Type.String()),
            }),
          ),
        ),
      }),
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        requireWorker(manager.getWorker(params.worker_id), params.worker_id);
        const at = new Date().toISOString();
        const verification: Omit<WorkerVerification, "updatedAt"> = {
          state: params.state,
          evidence: (params.checks ?? []).map((check) => ({
            type: "manual",
            label: check.name,
            status: check.status,
            details: check.summary,
            at,
          })),
          summary: params.summary,
          startedAt: at,
          completedAt: at,
        };
        await manager.recordVerification(params.worker_id, verification as WorkerVerification);
        return text(`Verification recorded for worker ${params.worker_id}: ${params.state}.`);
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_runtime_info"),
      label: "OpenCode Runtime Info",
      description:
        "Report OpenCode executable resolution/version, ACP wire protocol, runtime defaults and worker launch metadata without exposing credential values.",
      promptSnippet: "Inspect OpenCode runtime resolution",
      parameters: Type.Object({ worker_id: Type.Optional(Type.String()) }),
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        const workers = manager.listWorkers();
        const worker = params.worker_id
          ? requireWorker(manager.getWorker(params.worker_id), params.worker_id)
          : workers.at(-1);
        const launch = worker?.launch;
        const details = {
          package: "@opencode/cli",
          expectedVersion: launch?.expectedVersion ?? "2.4.6",
          executableVersion: launch?.executableVersion,
          commandResolution:
            launch?.commandResolution ?? (workers.length ? undefined : "not yet resolved"),
          wireProtocolVersion: launch?.wireProtocolVersion ?? 1,
          defaultAgent: "pi-supervised",
          worker: worker ? compactWorker(worker) : undefined,
        };
        return text(
          [
            `OpenCode package: @opencode/cli`,
            `expectedVersion: ${details.expectedVersion}`,
            `executableVersion: ${details.executableVersion ?? "not yet resolved"}`,
            `commandResolution: ${details.commandResolution}`,
            `wireProtocolVersion: ${details.wireProtocolVersion}`,
            launch?.configFingerprint
              ? `configFingerprint: ${launch.configFingerprint}`
              : undefined,
          ]
            .filter(Boolean)
            .join("\n"),
          details,
        );
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: name("worker_runtime_diagnostics"),
      label: "Worker Runtime Diagnostics",
      description:
        "Report supervisor store, queue, telemetry export and aggregate runtime diagnostics without secrets or full ACP transcripts.",
      promptSnippet: "Inspect OpenCode supervisor diagnostics",
      parameters: Type.Object({}),
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        const manager = await runtime.ensureManager(ctx);
        const workers = manager.listWorkers();
        const active = workers.filter(
          (worker) => !["completed", "failed", "cancelled", "disconnected"].includes(worker.status),
        );
        const details = {
          storeDirectory: runtime.store?.directory,
          snapshotError: runtime.store?.snapshotError,
          telemetry: runtime.exporter?.stats(),
          counts: {
            total: workers.length,
            active: active.length,
            queuedInstructions: workers.reduce(
              (count, worker) =>
                count + worker.instructions.filter((item) => item.status === "queued").length,
              0,
            ),
            openRequests: workers.reduce(
              (count, worker) =>
                count + worker.pendingRequests.filter((item) => item.state === "open").length,
              0,
            ),
          },
          workers: workers.map((worker) => ({
            workerId: worker.workerId,
            status: worker.status,
            runtimeId: worker.runtimeId,
            acpSessionId: worker.acpSessionId,
            eventSequence: worker.eventSequence,
            lastActivityAt: worker.lastActivityAt,
          })),
        };
        return text(JSON.stringify(details, null, 2), details);
      },
    }),
  );
}
