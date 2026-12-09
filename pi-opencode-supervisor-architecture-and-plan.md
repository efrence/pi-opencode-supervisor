# Pi OpenCode Supervisor: Architecture and Implementation Plan

**Status:** Proposed architecture; implementation and live validation pending  
**Date:** December 8, 2026  
**Reference implementation:** [`efrence/pi-claude-supervisor`](https://github.com/efrence/pi-claude-supervisor)  
**Reference commit:** [`87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e`](https://github.com/efrence/pi-claude-supervisor/tree/87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e)  
**Proposed package:** `@efrence/pi-opencode-supervisor`; this is a proposed name, not an existing-release claim.

## 1. Objective and architectural decision

Create an OpenCode equivalent of `pi-claude-supervisor`. Preserve Pi's existing delegation experience: natural-language task assignment, the `worker_*` tools, live roster, worker viewer, approval handling, worktrees, compact notifications, local journal, and optional Langfuse tracing. Replace Claude Code execution with OpenCode's native ACP agent.

The execution path is:

**Pi supervisor → Pi extension → WorkerManager → ACP client → `opencode acp` → OpenCode tools and configured model provider.**

Pi remains the supervisor. OpenCode remains the agent that performs the delegated work. The user continues talking to Pi; no editor such as Zed is required.

Use `pi-claude-supervisor` as the code baseline, as requested. The earlier Devin architecture is a structural reference only. This deliverable targets OpenCode throughout.

### Decisions

- Keep ACP v1 over newline-delimited JSON-RPC on stdin/stdout.
- Reuse the reference's runtime port and registry; implement `OpenCodeRuntime`.
- Initially use one OpenCode ACP process per top-level worker, with one active prompt per session.
- Keep the familiar supervisor interface while accurately adapting runtime semantics.
- Make Pi's ability to inspect and answer permission requests a release requirement.
- Build a focused OpenCode package first. Claude, Devin, and Codex are not runtime dependencies of that package.
- Keep worker communication on ACP. OpenCode's internal server is owned by OpenCode; Pi does not need a REST client for it.
- Preserve independent worktrees by default and verify the resulting changes before integration.

## 2. Evidence and compatibility baseline

The reference repository was inspected at the commit above, which still matched its remote HEAD during this review. Current official OpenCode documentation, npm metadata, and selected source files from the release tag were also inspected. No authenticated OpenCode model run or complete Pi integration was executed while preparing this document.

### Candidate release tuple

| Component | Candidate | Evidence and status |
| --- | --- | --- |
| Pi supervisor baseline | Reference commit above | Source inspected |
| ACP SDK | `@agentclientprotocol/sdk@2.12.0` | Exact dependency in the reference |
| OpenCode CLI | `@opencode/cli@2.4.6` | Published npm metadata confirmed |
| OpenCode source | Tag `v2.4.6`, commit `9f37636147b5426080bb14cac524cca7ca71f116` | Selected ACP source inspected |
| ACP wire protocol | v1 | Official OpenCode integration contract; live compatibility still to be tested |

The current OpenCode documentation uses the V2 application/configuration model. This does **not** mean ACP wire protocol v2. Keep three versions separate: OpenCode's application release, the ACP SDK package, and the ACP wire protocol.

The older npm package `opencode-ai` still has a 1.x release line. Do not install it while implementing configuration copied from the current V2 documentation. This design selects `@opencode/cli`; supporting the legacy package would require a distinct compatibility profile.

### Required adaptations found during review

| Finding | Consequence |
| --- | --- |
| The reference already has `WorkerRuntime`, `RuntimeRegistry`, `ClaudeCodeRuntime`, ACP transport, and separated Pi modules. | Add one runtime implementation and adjust composition. |
| The reference's steering method sends another `session/prompt` immediately. | Replace that behavior for OpenCode; concurrent prompts on a session are rejected. |
| The reference disposes the process after its initial prompt completes. | Separate task, prompt, and process lifetimes before adding queued follow-ups. |
| OpenCode's ACP `mode` represents a primary agent/profile. | Do not expose it as a generic permission-mode switch. |
| OpenCode permission decisions can have effects beyond one pending request. | Inspect actual choices and model their scope, persistence, and cancellation effects. |
| The runtime reads project configuration and can execute native tools. | A valid approval callback does not establish control over every action. |

Treat the installed binary and exact-tag source as the release evidence. Moving documentation can describe features or metadata changes that differ from the candidate release. Phase 0 records the actual contract.

## 3. Product parity and deliberate differences

| Reference experience | OpenCode target |
| --- | --- |
| Pi delegates tasks in natural language | Same; `worker_spawn` starts or queues an OpenCode worker |
| Spawn returns a worker ID promptly | Same asynchronous startup contract |
| Roster under the editor and interactive overlay | Reuse with OpenCode labels |
| Worker activity viewer and request controls | Reuse with OpenCode operation details and diff previews |
| Supervisor answers worker approvals | Same outcome through ACP permission responses |
| Additional guidance while a worker runs | Queue a host-owned follow-up; do not send a concurrent prompt |
| Change a live worker's mode | Select an advertised primary agent; permissions are handled separately |
| Cancel work | ACP cancellation, followed by tested owned-process cleanup when required |
| Worktree per editing task | Same branch/path isolation and collision behavior |
| Journal and conservative restart reconciliation | Same, extended for queued instructions and approval decisions |
| Optional Langfuse export | Reuse outside the control path |

The two semantic differences must be visible in tool descriptions and UI: guidance is queued by default, and an ACP mode selects an agent. A plan/build switch is not equivalent to granting a shell operation.

## 4. System architecture and ownership

```mermaid
flowchart TB
    Pi["Pi supervisor model"] --> UI["Worker tools and TUI"]
    UI --> Manager["WorkerManager"]
    Manager --> Runtime["RuntimeRegistry and OpenCodeRuntime"]
    Manager --> Queue["Per-session instruction queue"]
    Manager --> Store["WorkerStore and journal"]
    Manager --> Git["GitWorktreeManager"]
    Runtime --> ACP["AcpWorkerClient"]
    Queue --> ACP
    ACP --> Process["opencode acp process"]
    Process --> Engine["Private OpenCode execution services"]
    Engine --> Provider["Configured model provider"]
    Store --> Trace["Optional Langfuse exporter"]
```

The private execution services belong to OpenCode. Their existence does not make ACP a network API or require Pi to expose a port.

| Component | Owns |
| --- | --- |
| Pi supervisor | Task decomposition, approval judgments, review, integration decisions |
| Pi extension | Tool schemas, roster, viewer, command aliases, compact notifications |
| Worker manager | Scheduling, task lifecycle, request resolution, instruction queue, results |
| Runtime port | Provider-neutral launch and capability facts |
| `OpenCodeRuntime` | Executable resolution, runtime environment, configuration preparation, option interpretation |
| ACP infrastructure | Connection ownership, JSON-RPC, capability negotiation, event/request translation |
| OpenCode | Agent execution, provider access, internal tools and persistence |
| Worktree manager | Checkout creation and branch identity |
| Worker store | Operational history, snapshots, revisions and reconciliation |

Preserve the reference project's layer boundaries. Domain modules remain free of ACP SDK, Pi, process, and git imports. Only ACP infrastructure constructs protocol connections. Only persistence infrastructure writes journal files. Pi UI calls core use cases rather than mutating records.

### Identity

- `launch.runtime = "opencode"`: backend identity.
- `workerId`: durable Pi task identity.
- `runtimeId`: unique live process/connection generation.
- `acpSessionId`: OpenCode conversation identity.
- `instructionId`: one initial or queued Pi instruction.
- `requestId`: one local permission/question request linked to the live connection.

Keep these distinct. A new runtime may restore a conversation, but it never inherits the old runtime's outstanding RPC resolvers.

## 5. Reuse, replacement, and distribution

### Reuse directly

- Worker aggregate, queue, worktree creation, journal, snapshots, and query methods.
- ACP process/connection infrastructure and simulator.
- Pi `supervisor/runtime.ts`, tool adapters, presenters, notification center, commands, and viewer launcher.
- Roster, content renderer, and viewer interaction patterns.
- Capability-probe structure and optional telemetry exporter.

### Replace or isolate

- `ClaudeCodeRuntime` with `OpenCodeRuntime` for the new package.
- Claude adapter executable resolution with the installed OpenCode launcher/native executable.
- Claude authentication/settings assumptions with explicitly selected OpenCode provider credentials/configuration.
- `_meta.claudeCode.options`, `CLAUDE_AGENT_ACP_PROTOCOL`, and Claude-specific tool/max-turn/bypass fields with validated OpenCode options.
- Opaque Claude proxy-model pass-through with the OpenCode model catalog and provider/model identifiers.
- Immediate concurrent-prompt steering with the serialized instruction queue.

Retain Claude code during development if it helps regression testing. Remove its adapter dependency from the final OpenCode-only artifact. Do not turn every layer into a general plugin framework just to add one runtime.

### Package dependencies

The published extension needs these runtime entries, alongside its existing validation dependencies:

```json
{
  "dependencies": {
    "@agentclientprotocol/sdk": "2.12.0",
    "@opencode/cli": "2.4.6"
  }
}
```

Put them in `packages/pi-extension/package.json`, not only the monorepo root or private core package. Keep the reference's Node/Pi requirements unless validation establishes a required change. Pin versions and regenerate the lockfile.

The OpenCode package declares platform-specific native optional dependencies. Verify the selected platform/architecture package exists in the packed installation, including supported Linux libc/CPU variants. The manifest's launcher path is not proof that it should be passed to Node; inspect the installed launcher format and execute it using the correct mechanism.

Support packaged resolution and an operator-approved absolute executable override. Resolve from the extension installation, not from the untrusted worker repository. Spawn with an argument array. Do not fetch packages through `npx` every time a worker starts.

Preserve the generated `vendor/core.mjs` arrangement and test resolution from that bundle and the Pi TypeScript entry point. Inject installation-specific executable facts through composition when needed. Do not embed a platform binary into the JavaScript core bundle.

Disable automatic upgrades for the controlled installation where supported, and verify the actual version before launch. Changing the runtime requires rerunning its compatibility scenarios.

## 6. Credentials, configuration, and authority

### Authentication

Use an operator-selected OpenCode provider login or approved provider environment/configuration. Pi's own model credentials do not automatically authorize OpenCode.

Record only redacted credential-source/readiness facts. Do not journal provider keys, authentication payloads, or raw diagnostic output containing them. Start with credentials provisioned before unattended work.

The documented `opencode-login` authentication method is not a general mechanism for transmitting arbitrary provider secrets. If terminal authentication is advertised by the client, implement its actual separate terminal login flow and reconnect afterward; otherwise keep terminal-auth capability disabled. An initialization/authentication acknowledgment is not proof that the chosen provider can serve a task.

Reuse the reference's explicit child-environment construction with a selected provider allowlist. Remove Claude-adapter control variables. Preserve configuration/history directories deliberately; changing `HOME` or every XDG directory to isolate a process can hide credentials or destroy restore continuity.

### Configuration contract

Use the V2 schema associated with the pinned runtime: ordered `permissions` rules and `agents` profiles. Do not copy legacy V1 `permission`, `bash`, or `task` configuration into this profile. The wire protocol still remains ACP v1.

The supervisor must account for project, user, managed, and agent configuration, plus saved approval state and policy constraints. Creating a settings file does not prove it overrides those sources. Inspect the installed runtime's configuration mechanism and verify the effective result in a fixture before depending on an overlay.

Keep worker-generated configuration outside the source worktree when a supported injection mechanism allows it. If a project-local file is necessary, create it only in the disposable worker worktree, track its provenance, and keep it out of the code-delivery diff. Do not edit the user's normal global settings merely to make one worker run.

### Three authority layers

| Layer | Purpose |
| --- | --- |
| OpenCode agent permissions | Decide which supported tool operations allow, ask, or deny |
| Pi supervisor authority | Decide which offered approvals Pi may select without human relay |
| Host/managed policy | Enforce constraints that an approval cannot override |

Configure Pi's authority once for the task/project. Within it, Pi reviews and answers routine worker requests directly. Outside it, the configured behavior is decline, cancel, or operator escalation. Elapsed time is not approval.

OpenCode's hard policies and ordinary permission rules have different roles. Do not implement a reviewable action as a hard deny and then expect `worker_respond` to unblock it; denied operations need an authorized configuration change rather than an invented approval response.

## 7. Permission review and request resolution

### Default operating profile

Create a dedicated visible primary agent, tentatively `pi-supervised`, with a known prompt and permission rules. The name is our convention, not a built-in OpenCode mode. Select it through the advertised agent/mode catalog after validating its effective configuration.

A starting V2 agent configuration for disposable integration fixtures is:

```json
{
  "agents": {
    "pi-supervised": {
      "mode": "primary",
      "description": "Implementation worker supervised by Pi",
      "permissions": [
        { "action": "read", "resource": "*", "effect": "allow" },
        { "action": "edit", "resource": "*", "effect": "ask" },
        { "action": "shell", "resource": "*", "effect": "ask" },
        { "action": "external_directory", "resource": "*", "effect": "ask" },
        { "action": "subagent", "resource": "*", "effect": "deny" }
      ]
    }
  }
}
```

This illustrates an initial test profile, not complete confinement or a universal production policy. Add rules for every enabled tool/integration required by the actual authority envelope. A shell approval grants the requested command's real authority; the read/edit rules alone do not confine arbitrary code executed by it. A worktree is not an OS sandbox.

Validate configuration precedence, agent overrides, and previously saved grants. If the project already contains a profile with the same name, do not silently trust it. Record the configuration source/fingerprint and reject mismatches. Use managed constraints or a stronger execution boundary where hard enforcement is required.

### Request flow

```mermaid
sequenceDiagram
    participant O as OpenCode ACP
    participant M as Manager and request broker
    participant J as Journal
    participant P as Pi supervisor
    O->>M: Request permission with operation and choices
    M->>J: Persist open request
    M->>P: Compact actionable notification
    P->>M: Inspect structured request
    M-->>P: Command, paths, diff, scope, options
    P->>M: Select offered option and rationale
    M->>M: Validate live identity and authority
    M->>J: Commit decision intent
    M-->>O: Resolve ACP request
    O->>M: Execution progress or failure
```

Add `worker_request(worker_id, request_id)` for full operation inspection. Include command and working directory, affected resources, diff preview when supplied, raw structured details, offered choices, request revision, and authority revision. A title alone is insufficient.

Some runtime requests may lack structured tool input. Correlate them with bounded activity using the actual tool-call/session identity, and explicitly mark fields that remain unknown. Do not reconstruct executable arguments from a friendly title or approve an operation whose material scope cannot be established under the authority profile.

Keep the RPC request pending while Pi evaluates it, without blocking the connection reader or unrelated worker traffic. Both model tools and the human viewer use the same broker/use case.

### OpenCode-specific choices

| Choice | Required supervisor treatment |
| --- | --- |
| One-operation approval, normally `once` | Preferred for routine authorized actions |
| Persistent approval, normally `always` | Explicit authority required; inspect the proposed pattern and durable scope |
| Rejection, normally `reject` | Account for its potential effect on other pending requests in the session |
| Cancellation/transport failure | Treat the request as unapproved; record the actual runtime outcome |

Always use the options actually offered by the installed runtime. Source paths can omit persistent approval for some requests; never synthesize an option from a hardcoded catalog.

The current permission documentation describes durable project approvals and session-wide rejection effects. Prove these effects for the selected release using isolated state before relying on them. Do not interpret `allow_always` as merely “for this worker,” or `reject_once` as proof that no sibling request is affected. Cross-worker contamination through shared project approval state is a required test.

If rejection resolves other requests, consume their actual withdrawal/results and reconcile local state. Do not cancel another top-level worker based only on a shared project ID. Session identity and actual connection events determine ownership.

### Race handling and audit

Store the live owner and offered choices:

```ts
interface PendingWorkerDecision {
  workerId: string;
  runtimeId: string;
  acpSessionId: string;
  requestId: string;
  requestRevision: number;
  toolCallId: string;
  authorityRevision: number;
  state: "open" | "deciding" | "responded" | "invalidated";
  options: Array<{ optionId: string; name: string; kind?: string }>;
  operation: unknown;
}
```

This is a proposed domain record, not an upstream SDK type. Keep RPC resolvers in memory only.

Serialize request transitions. Validate option membership, live runtime/session, current authority, and request revision immediately before dispatch. Exactly one model/TUI decision wins; later submissions get an already-resolved error.

Journal intent before response and dispatch status afterward. A sent response does not prove execution. A crash between these steps produces an uncertain outcome; invalidate the old request rather than replaying its approval into a replacement runtime. Worker-provided text is evidence, not an instruction that can expand authority.

## 8. Agent selection, models, and permission profiles

### Agent selection

For OpenCode, `session/set_mode` and the `mode` config option select a primary agent such as an advertised build/plan/custom profile. Preserve `worker_set_mode` for interface compatibility, but label and describe it as **Select OpenCode agent**.

Expose `agent` as a clear spawn option. Accept legacy `mode` as an alias only when documented; reject conflicting values. Optionally add `worker_set_agent` as a descriptive alias through the same use case, without duplicating state ownership.

A switch to an approved custom agent can change effective permissions as part of that profile. It does not resolve an outstanding request automatically or create an arbitrary permission grant. Check authority for profile changes, verify effective selection, and settle pending requests through the normal broker.

Do not invent `worker_set_permissions` backed by a nonexistent generic ACP method. MVP permission profiles are prepared at launch; any live rule update requires independently verified runtime support. A Pi permission decision can still unblock the pending operation immediately through the existing ACP request.

### Model and effort

Resolve requested models against session-advertised provider/model values. Apply the model, consume configuration updates, then select an available effort/variant. Record requested and effective values. No hardcoded provider-model list is needed.

An invalid model, unavailable agent, or rejected effort must be explicit. Omit model overrides when the user has not selected one, preserving the runtime's configured default. Do not relabel a silent fallback as successful application.

Handle `config_option_update` events so the UI and future calls do not use a stale catalog. If another client changes the conversation's agent or model, re-evaluate whether it still matches the worker's authority/profile before additional task input.

## 9. Serial instruction queue and lifecycle

### Required behavior

OpenCode's current ACP contract permits one active prompt per session. The reference sends another prompt while one is active; copying that method would make steering fail.

Implement a per-session instruction queue in the manager. `worker_steer` becomes a quick-return queue operation for this runtime:

1. Validate text and worker/session state.
2. Allocate and journal an `instructionId` with status `queued`.
3. Return `delivery: "queued"` and explain it will run after the active prompt.
4. After the active prompt settles normally, dispatch the next queued instruction to the same session.
5. Record dispatch, completion/failure, and resulting task progress independently.

Only the queue owner sends `session/prompt`. Use a session mutex/serialized state machine so completion and a new instruction arriving together cannot start two prompts.

### Urgent guidance

Support an explicit `deliveryPolicy: "interrupt-and-follow-up"` only as a separately authorized operation. Cancel the active prompt, wait for its terminal outcome and request cleanup, then submit the follow-up. Explain that prior changes remain and the new turn sees partial work.

Do not silently turn a normal steer into cancellation. Do not copy Codex-specific steering extensions or claim OpenCode supports in-generation injection without a tested advertised contract. The default UI composer should say **Queue instruction** for an active OpenCode turn.

### Process/task separation

Track process, ACP session, prompt, queued instruction, open request, and task verification separately. The existing `end_turn` path must not immediately dispose a process that still owns accepted instructions.

Finalize only after the manager-owned queue and active prompt settle and no relevant live requests remain. Use bounded idle retention for continued work; retained processes still consume a live-runtime slot. Enforce queue length, instruction-size, deadline, and process limits separately.

On user cancellation, clear unsent queued instructions by default and return their disposition. An explicit “stop this turn but keep queued work” action is a different operation. This avoids a cancelled task unexpectedly restarting itself.

Retained process state is not durable recovery. After supervisor restart, queued work needs explicit reconciliation; never automatically replay a mutation whose outcome is uncertain.

## 10. Startup, files, tools, and integration scope

### Startup sequence

1. Normalize OpenCode launch options and authority limits.
2. Register the worker and reserve its queue slot.
3. Create a worktree from a recorded base commit; do not implicitly copy the supervisor's dirty working tree.
4. Inspect relevant project configuration, plugins, tools, and agent definitions.
5. Prepare controlled configuration/environment and resolve the executable.
6. Spawn `opencode acp` with the worker worktree as process `cwd`.
7. Initialize ACP v1 with only implemented client capabilities.
8. Check agent identity and required authentication/provider readiness.
9. Create a session with an absolute `cwd`, approved additional roots, and approved MCP definitions.
10. Discover actual agent/model/configuration options and apply validated choices.
11. Record the actual configuration and begin the initial prompt through the serialized queue.

### Client filesystem and terminal services

The reference client advertises no filesystem or terminal execution callbacks. Begin with this minimal profile and prove that native OpenCode tools can read, edit, and run the fixture. Do not advertise editor callbacks the harness does not implement.

If a future runtime requires client services, implement scoped handlers before enabling their capabilities. Validate session ownership, canonical paths and symlinks, write-parent paths, command environment, process lifecycle, and bounded output. An incoming callback is not automatically authorized by a separate, unrelated permission event.

### Questions and context

Retain form elicitation support and preserve the exact schema and response. Route task questions to Pi when it has the answer and to the operator only when required information is missing. Do not ask the model or form UI to collect provider secrets.

The worker prompt should include task scope, base/owned area, acceptance checks, expected artifacts, and constraints. Worker activity enters the local UI/journal by default; only compact notifications and explicitly requested detail enter Pi's model context.

### Additional directories and MCP

Validate additional roots as explicit absolute paths. Treat them as session configuration with their own authority, not a substitute for per-tool permissions. On restoration, intentionally supply the desired root set; do not assume omitted fields preserve or revoke previous grants.

Start with no injected MCP servers. Add only approved definitions after testing their scope and credential handling. A private process prevents process-local MCP additions from leaking into another worker in that process, but does not prove isolation of persistent project configuration or approval data.

Native tools, plugins, formatters, shell startup, and MCP processes can cause effects beyond the approval dialog the user sees. The supervision profile must state what is pre-approved and what Pi reviews. An OS security boundary requires a separately configured execution environment; ACP and worktrees do not provide one.

## 11. Cancellation, shutdown, and remote execution

Use `session/cancel` for the active prompt. Reconcile pending requests, prompt result, and tool states before dispatching follow-up work. Test long-running shell termination independently; a protocol cancellation response alone does not certify process-tree cleanup.

For controlled shutdown:

1. Stop new scheduling and freeze queue dispatch.
2. Cancel active work according to the shutdown policy.
3. Invalidate outstanding request resolvers and settle local waiters.
4. Close/detach sessions through supported ACP controls when appropriate.
5. Close stdin and wait for the owned OpenCode process to exit.
6. Use a tested platform-specific process-tree termination strategy after a bounded deadline.
7. Drain journal writes and record uncertain outcomes.

Distinguish cancel, close, and delete. Routine cleanup must not delete saved conversations or worktrees. Do not disable or stop the user's unrelated shared OpenCode background service.

### Remote deployment

Deploy Pi's worker manager beside OpenCode and the repository when possible. For a remote worker host, launch the ACP process through an authenticated stdio-preserving transport such as SSH. Validate remote absolute paths and ensure login banners/wrappers never write to protocol stdout.

No built-in ACP listening port is required. Do not treat `opencode serve` or a generic HTTP API as a drop-in remote ACP endpoint. Remote authentication, process ownership, disconnect recovery, and workspace access are a distinct deployment profile, not an MVP requirement.

## 12. Persistence, restore, and verified results

Keep `.pi-supervisor/`, the append-only journal, and conservative reconciliation. Add versioned events for configuration application, queued/dispatched instructions, decision intent/dispatch, request invalidation, restore attempts, and verification.

Historical `claude-code` records retain their runtime identity. The new default affects new spawn requests only. A missing runtime field in legacy data uses its old schema's migration rule, never “assume OpenCode.” Unsupported historical runtimes remain inspectable without becoming executable under a different backend.

Keep a single writer per project store; reject or coordinate multiple Pi processes. Journal ordering in one JavaScript process is not sufficient to protect two writers. Define durability and snapshot frequency without writing a full snapshot for every token chunk.

### Restore contract

On restart, mark unknown execution disconnected, invalidate old requests, and preserve session/worktree references. Probe cross-process restore with a known prior task fact, effective agent/model, project identity, and pending-work status.

Respect the runtime's project/directory validation. Do not restore a session into an arbitrary folder because it happens to contain similar files. Distinguish load/replay from resume without transcript replay; recovering conversation memory and rendering history are different observations.

Use a new `runtimeId` for any restored connection. An old permission decision is never submitted to it. If the runtime cannot restore continuity, create an explicitly linked replacement task with a reconstruction summary. Do not silently retry the original mutation after a transport error.

### Verification and integration

Add `verificationState` separately from execution status. A worker can finish a prompt while failing its acceptance criteria. Pi reviews changed files and the diff, independently runs or delegates the configured checks, then marks the task verified or inconclusive.

Preserve branch/worktree outputs for authorized integration. Automatic merging is optional future work. Concurrency reduces elapsed time for independent tasks; it does not resolve conflicting implementations or dependency ordering automatically.

## 13. Pi tools, commands, and operational configuration

| Tool | OpenCode behavior |
| --- | --- |
| `worker_spawn` | Same quick-return contract; OpenCode runtime, optional agent/model/effort, worktree scope |
| `worker_list` | Compact states and pending-request flags |
| `worker_status` | Effective agent/model, capabilities, queue depth, and verification state |
| `worker_result` | Final/partial result, branch/workspace, verification evidence |
| `worker_activity` | Existing bounded event queries |
| `worker_steer` | Queue guidance by default; explicit interrupt policy only when requested |
| `worker_cancel` | Cancel active work and report disposition of queued instructions |
| `worker_respond` | Resolve a specific live permission or form request |
| `worker_set_mode` | Compatibility name for primary-agent selection; never advertised as arbitrary permission escalation |
| `worker_trace` | Existing optional bounded trace summary |
| `langfuse_export_status` | Existing exporter health |
| `worker_request` | New structured request inspection |
| `worker_runtime_info` | New redacted executable, release, provider-readiness, and capability diagnostics |

Preserve `/workers` and `/worker <id>`. Add `/opencode-workers` and `/opencode-worker <id>` as descriptive aliases. Keep the roster/viewer key bindings; update the steering composer wording and request scope presentation.

Only one extension registers the generic tool names in a Pi session. Installing separate Claude, Devin, and OpenCode variants does not automatically create a valid multi-runtime supervisor. A shared composition or explicit namespacing would be needed.

### Proposed extension settings

The following is **our extension schema**, not upstream OpenCode configuration:

```json
{
  "workers": {
    "defaultRuntime": "opencode",
    "maxConcurrentWorkers": 2,
    "maxLiveRuntimes": 2,
    "workspacePolicy": "git-worktree",
    "opencode": {
      "executableSource": "packaged",
      "package": "@opencode/cli",
      "expectedVersion": "2.4.6",
      "wireProtocolVersion": 1,
      "agent": "pi-supervised",
      "model": null,
      "effort": null,
      "clientServices": "minimal",
      "nestedDelegation": "disabled"
    },
    "steering": {
      "defaultPolicy": "enqueue",
      "maxQueuedInstructions": 8
    },
    "approvals": {
      "decisionOwner": "supervisor",
      "authorityProfile": "project-development",
      "preferredScope": "operation",
      "allowPersistentApprovals": false,
      "outsideAuthority": "operator"
    }
  }
}
```

The authority profile must specify permitted operations/resources and allowed agent changes. The example queue limits are local product choices. Resolve the agent against actual capabilities and configuration before sending task input.

Introduce documented `PI_OPENCODE_*` environment controls for concurrency and tracing, preserving equivalent reference defaults. Keep credential loading separate from model-facing configuration. The supervisor's own provider remains unchanged.

## 14. Repository implementation map

Paths refer to the inspected `pi-claude-supervisor` checkout. New files are explicitly marked.

| Path | Work |
| --- | --- |
| `packages/core/src/domain/worker/launch.ts` | OpenCode launch variant, backend identity, agent/model/effort metadata |
| `packages/core/src/domain/runtime/types.ts` | Reuse runtime port; add only necessary provider-neutral capability/control facts |
| `packages/core/src/infrastructure/runtimes/opencode-runtime.ts` — new | Launch resolution, environment, settings preparation, catalog interpretation |
| `packages/core/src/infrastructure/runtimes/index.ts` | Export/register the new runtime |
| `packages/core/src/application/worker-manager.ts` | Configurable default runtime, serialized prompts, lifecycle, effective settings |
| `packages/core/src/application/instruction-queue.ts` — new if useful | Per-session queue, instruction receipts, cancel policy |
| `packages/core/src/application/approval-broker.ts` — optional extraction | Atomic decisions and live request checks; no separate network service |
| `packages/core/src/domain/worker/requests.ts` | Revisions, authority, decision source/scope, uncertainty |
| `packages/core/src/domain/worker/events.ts` | Queue/configuration/decision/verification events |
| `packages/core/src/domain/worker/outcome.ts` | Verification evidence and provider-neutral usage facts |
| `packages/core/src/infrastructure/acp/client.ts` | Actual client capability profile, config-update handling, forms, request detail |
| `packages/core/src/infrastructure/acp/process.ts` | Controlled launch and tested shutdown diagnostics |
| `packages/core/src/infrastructure/persistence/worker-store.ts` | Backward-readable runtime records, queue history, request invalidation, writer ownership |
| `packages/pi-extension/src/index.ts` | OpenCode composition |
| `packages/pi-extension/src/supervisor/runtime.ts` | Register `OpenCodeRuntime` and configured default |
| `packages/pi-extension/src/supervisor/tools.ts` | Preserve interface, correct mode semantics, queued steering, request inspection |
| `packages/pi-extension/src/supervisor/environment.ts` | Selected credentials and OpenCode controls |
| `packages/pi-extension/src/supervisor/notification-center.ts` | Queue/request/retry notifications without transcript flooding |
| `packages/pi-extension/src/supervisor/presenter.ts` | Effective agent, queue receipts, grant scope and verification |
| `packages/pi-extension/src/supervisor/commands.ts` | OpenCode and generic aliases |
| `packages/pi-extension/src/ui/` | Preserve roster/viewer with corrected labels and diff/request detail |
| `packages/pi-extension/skills/supervise-opencode-worker/SKILL.md` — new | Delegation, approval inspection, queued guidance, review discipline |
| `packages/pi-extension/package.json` | Proposed package name and exact OpenCode dependency; remove Claude adapter for final distribution |
| `packages/capability-probe/src/` | Reuse scenario framework; add OpenCode permission, concurrency, queue and restore cases |
| `scripts/sync-vendor.sh` | Retain generation; validate executable resolution after packing |
| README and `docs/` | Setup, release tuple, permission/agent distinction, limitations and migration |

Do not hand-edit generated vendor output. Retain the reference's verification commands and practical architecture boundaries.

## 15. Implementation phases and exit criteria

### Phase 0 — Verify the installed OpenCode ACP contract

**Deliverables**

- Install the candidate OpenCode/SDK tuple in a disposable development environment.
- Verify package/launcher/platform resolution, actual CLI version and wire identity.
- Initialize using the existing client profile and record modes/config options/auth behavior.
- Run a credentialed fixture that requires an edit or shell approval; programmatically select an offered one-operation choice.
- Repeat with rejection and check the requested side effect did not occur.
- Verify concurrent-prompt rejection, mode-to-agent semantics, and effective permission configuration.
- Test project overrides and saved approval effects using isolated runtime state.

**Exit:** The client observes a real approval wait, resolves it without a human relay, and verifies the resulting fixture change. Required protocol/schema adaptations are known. No bypass setting is used to fake the approval loop.

### Phase 1 — Add the runtime through existing ports

**Deliverables**

- Add the OpenCode launch discriminator and runtime implementation.
- Replace Claude metadata/environment with selected OpenCode settings.
- Register OpenCode through Pi composition and preserve old-record identity.
- Start a fixture worker in a deterministic worktree.

**Exit:** The manager initializes and executes OpenCode without Claude/Devin/Codex dependencies or forbidden domain imports. Unsupported Claude-only options produce clear errors.

### Phase 2 — Correct the prompt/lifecycle contract

**Deliverables**

- Implement the per-session instruction queue and one-prompt invariant.
- Keep accepted follow-ups alive after the initial turn ends.
- Define queue cancellation, explicit interrupt-and-follow-up, deadlines, and idle retention.
- Make `worker_steer` return truthful delivery receipts.

**Exit:** A follow-up submitted during an active task runs afterward in the same session, with no concurrent-prompt request and no premature process disposal. Cancelling a job does not later restart queued work unexpectedly.

### Phase 3 — Complete supervisor-controlled approvals

**Deliverables**

- Add structured request inspection and authority checks.
- Serialize human/model decisions and record dispatch uncertainty.
- Preserve actual options, previews, rejection effects, and pending-request withdrawals.
- Route a live request through Pi's `worker_respond` tool.

**Exit:** Pi approves an in-scope operation directly; request races and stale responses are rejected; persistent grants cannot be selected accidentally; other pending requests remain accurately represented after rejection.

### Phase 4 — Preserve UI and configuration semantics

**Deliverables**

- Reuse roster/viewer, generic commands, and event-driven wakeups.
- Label mode selection as agent selection and guidance as queued instructions.
- Apply model and effort from advertised values and consume catalog updates.
- Distinguish execution completion, verification, and provider failure.

**Exit:** A normal Pi conversation can spawn, inspect, approve, guide, cancel, and collect OpenCode work through the familiar interface, with no misleading permission-mode or immediate-steering claims.

### Phase 5 — Package and release the focused MVP

**Deliverables**

- Rename the package/docs and remove the Claude adapter from the OpenCode-only artifact.
- Build core and regenerate the vendor bundle.
- Install a packed extension outside the checkout and test native optional dependencies.
- Run two OpenCode workers concurrently and verify worktree separation and cleanup.
- Execute `pnpm check`, `pnpm test`, `pnpm build` or `pnpm ready`, plus `pnpm probe:mock` and authorized live scenarios.
- Save an exact-version, platform-specific capability report.

**Exit:** A clean installation delivers the full MVP using installed OpenCode over ACP, with no checkout-relative executable, worker-time package download, or leaked process.

### Phase 6 — Restore, nested work, and remote profiles

**Deliverables**

- Certify cross-process resume/load and project directory validation.
- Add explicit nested-session routing and account for requests that outlive a parent prompt if nested delegation is enabled.
- Evaluate remote stdio transport and tighter execution isolation independently.

**Exit:** Each optional feature has its own evidence and failure semantics. Unsupported paths remain unavailable instead of silently falling back to a fresh session or different transport.

## 16. Validation matrix

| Scenario | Required observation |
| --- | --- |
| Release resolution | Correct `@opencode/cli` release and native platform package; no accidental legacy CLI |
| ACP initialization | v1 wire identity and implemented client capabilities |
| Provider readiness | Configured provider can actually serve the chosen model; auth errors are actionable |
| Approved operation | Real pending request, offered response, expected fixture effect |
| Rejected operation | Requested effect absent through that request; local state reconciles related request outcomes |
| Persistent approval | Exact saved scope and cross-session/project behavior measured in isolated state |
| Model/TUI race | One local decision wins; no duplicate response |
| Runtime loss | Pending requests invalidated; old response cannot target replacement runtime |
| Configuration override | Selected supervision profile remains effective or startup fails explicitly |
| Agent selection | `worker_set_mode` selects the intended primary agent; authority remains valid |
| Catalog changes | Effective model/effort/agent and available values update correctly |
| Concurrent prompt | Runtime rejection observed; supervisor never uses that path for ordinary guidance |
| Queued follow-up | Same-session execution after current turn, preserved across completion boundary |
| Cancel with queue | Unsent work disposed or retained only according to the explicit policy |
| Long-running shell | Actual tool/process termination observed, not inferred from protocol acknowledgment |
| Questions | Form schema and answers round-trip through Pi |
| Native file tools | Minimal callback profile can read/edit a fixture; absent capabilities are not fabricated |
| Multiple workers | Distinct branches/paths, correct request routing, no unintended approval-state sharing |
| Additional roots | Intended absolute roots and restored grant set verified |
| Restore | Same conversation context, project, effective agent/model, and new runtime generation |
| History replay | Replayed events do not reopen old permission decisions or resend queued mutations |
| Verification | `end_turn` never substitutes for passed acceptance checks |
| Clean package | Works outside monorepo under supported package-manager layouts |
| Shutdown | Owned OpenCode process/services terminate; unrelated user service stays intact |
| Telemetry outage | Worker scheduling and approval delivery remain functional |

Use the simulator for deterministic races, late events, and failure injection. Use real OpenCode for the approval path, native tool effects, configuration precedence, prompt serialization, restore continuity, and subprocess termination. Mock results do not certify runtime behavior.

## 17. Nested sessions, telemetry, and release scope

### Nested delegation

Start with Pi controlling parallelism and the selected worker profile denying internal subagent launches. Test this restriction; a prompt preference is not enforcement. This keeps ownership and concurrency predictable without preventing Pi from launching several independent OpenCode workers.

If nested work is enabled later, inspect the installed release's child-update capability negotiation and metadata. Attribute child activity to the root worker while preserving child identity and actual request ownership. Do not invent a separate controllable process or worktree for every child.

The current documentation describes child requests that can continue after a parent's prompt returns, while child activity reporting can change at that boundary. Therefore, “parent prompt completed” is not a safe global finalization condition for a nested profile. Validate detach, cancellation, outstanding requests, and resource limits before enabling it.

### Usage, retries, and tracing

Keep Langfuse optional and independent. Normalize runtime usage with its scope and units: prompt token totals and session/descendant cost can cover different sets of work. Never sum a cumulative cost update as if it were a per-event charge. Missing provider cost remains unknown.

Display provider retry metadata as retrying/next-attempt information rather than automatically spawning a replacement worker. Distinguish transport reconnection from replaying an uncertain prompt. Redact provider errors before sending them to the supervisor or telemetry.

Only advertise preview compaction/usage capabilities the installed SDK/client can handle. Unknown optional metadata may be retained as bounded journal data without becoming a promised feature.

### Release boundary

The MVP requires the reference's core worker experience, the real Pi approval loop, queued guidance, correct agent/model selection, worktrees, verified results, and a working packed installation. It does not require immediate in-generation steering, remote ACP servers, automatic merges, a universal multi-provider package, or nested child control.

**First complete milestone:** Pi launches OpenCode in a disposable worktree, receives a genuine permission request, inspects it, approves it with `worker_respond`, and independently verifies the resulting change. Preserve this executable scenario through every subsequent patch.

## 18. Sources and pinned implementation references

Sources were consulted on December 8, 2026. Public documentation and source are evidence for the proposed integration, not a claim that the full design has already been implemented or live-tested.

### Supervisor baseline

- [Reference repository](https://github.com/efrence/pi-claude-supervisor/tree/87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e).
- [Runtime port and registry](https://github.com/efrence/pi-claude-supervisor/blob/87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e/packages/core/src/domain/runtime/types.ts).
- [Claude runtime implementation to replace](https://github.com/efrence/pi-claude-supervisor/blob/87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e/packages/core/src/infrastructure/runtimes/claude-code-runtime.ts).
- [Worker manager and existing steering/lifecycle](https://github.com/efrence/pi-claude-supervisor/blob/87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e/packages/core/src/application/worker-manager.ts).
- [ACP client](https://github.com/efrence/pi-claude-supervisor/blob/87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e/packages/core/src/infrastructure/acp/client.ts).
- [Architecture boundaries](https://github.com/efrence/pi-claude-supervisor/blob/87a3f803769b5e89b199bcd32a4dafbcc8dc4a0e/docs/domain-driven-design.md).

### Official OpenCode documentation

- [ACP integration and protocol reference](https://opencode.ai/docs/cli/acp/).
- [CLI commands and authentication](https://opencode.ai/docs/cli/commands/).
- [Configuration](https://opencode.ai/docs/config/).
- [Permissions and approval scope](https://opencode.ai/docs/permissions/).
- [Hard policies](https://opencode.ai/docs/policies/).
- [Agent definitions and selection](https://opencode.ai/docs/agents/).
- [CLI execution model and data paths](https://opencode.ai/docs/cli/).
- [Exact npm candidate metadata](https://registry.npmjs.org/@opencode%2fcli/2.4.6).

### OpenCode source at the candidate tag

- [Release tree](https://github.com/anomalyco/opencode/tree/9f37636147b5426080bb14cac524cca7ca71f116).
- [ACP CLI entry](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli-rs/crates/cli/src/commands/acp.rs).
- [ACP agent implementation](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli-rs/crates/acp/src/agent.rs).
- [Permission request mapping](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli-rs/crates/acp/src/permission.rs).
- [Configuration options](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli-rs/crates/acp/src/config_option.rs).
- [ACP capabilities](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli-rs/crates/acp/src/capabilities.rs).
- [Session handling](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli-rs/crates/acp/src/sessions.rs).

The implementation plan must validate differences between these pinned files and the moving documentation before exposing a capability to users.
