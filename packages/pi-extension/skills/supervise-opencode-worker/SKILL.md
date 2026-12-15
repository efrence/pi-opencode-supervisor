---
name: supervise-opencode-worker
description: Coordinate independent OpenCode workers through Pi worker_spawn/worker_status/worker_request/worker_respond tools. Use when delegating implementation work to OpenCode while Pi remains the supervising agent.
---

# Supervising OpenCode workers

Pi is the supervisor. OpenCode workers are independent ACP agents; their transcripts and tool output do not automatically enter Pi context.

When `opencode_worker_spawn` is available, this supervisor is coinstalled with other(s): use the `opencode_` prefix for every tool named below (for example `opencode_worker_respond`, `opencode_langfuse_export_status`). Unprefixed `worker_*` tools belong to a different supervisor. Use `/opencode-worker <workerId>` to open a OpenCode worker directly.

## Delegation pattern

1. Delegate only work that is independent enough to run in parallel: isolated implementation, migrations, test-writing, investigation, or repair with clear acceptance criteria.
2. Spawn with `worker_spawn` using a complete prompt:
   - objective and acceptance criteria;
   - relevant files, commands, and constraints;
   - what not to change;
   - whether tests must be run;
   - when the worker should stop and ask because requirements are ambiguous.
3. Prefer the default `workspacePolicy: "git-worktree"` for repository edits. Use `workspacePolicy: "existing"` only when the user explicitly wants edits in the current checkout or the task is read-only.
4. After a successful spawn, end the turn or do independent work. Do not poll. Never use `sleep`, shell retry loops, or repeated status checks merely to wait; worker notifications wake Pi for terminal events, requests, disconnections, meaningful progress, inactivity, or heartbeat.

## Status, results, and activity

- `worker_list` gives compact state for all workers.
- `worker_status` gives truthful state, requested/effective agent/model/effort, capability support, serial instruction queue state, verification state, workspace, and open requests.
- `worker_result` returns the latest completed instruction/final outcome. If the worker is active, it returns current state rather than pretending completion.
- `worker_activity` deliberately imports bounded journal events into supervisor context. Use a small `limit` and increase `since_sequence` incrementally. Nested subagent updates are collapsed by default.
- `/workers` opens the interactive roster; `/worker <workerId>` opens the live viewer in the TUI.

## Permission and input requests

Permission and elicitation requests are arbitrated by Pi. They appear in worker notifications and in `pendingRequests`.

1. Always call `worker_request(worker_id, request_id)` before deciding.
2. Inspect the structured operation: action, tool, command, cwd, paths/resources, diff preview, raw input availability, unknown fields, offered options, runtime/session identity, authority revision, and request revision.
3. Call `worker_respond` with exactly one offered `option_id`, or `cancel: true`.
4. Never invent option IDs. OpenCode normally offers `once`, sometimes `always`, and `reject`, but only the live request's offered options are valid.
5. Prefer one-time approval. Persistent `always` approval requires explicit operator enablement through `PI_OPENCODE_ALLOW_PERSISTENT_APPROVALS=1` and deliberate use of `allow_persistent`; otherwise it fails.
6. If material scope is unknown or too broad, do not approve. Cancel the request and steer the worker with narrower instructions.
7. Requests can become stale when the runtime exits, is cancelled, or the supervisor restarts. Treat stale/invalidated responses as normal races, not corruption.
8. Nested subagent requests are marked `nested: true`. Nested delegation is denied in the default supervised profile.

For structured input/elicitation, use `worker_answer` with `accept`, `decline`, or `cancel` and the requested content when accepting.

## Steering, agent selection, and cancellation

- `worker_steer` normally returns a truthful `delivery: "queued"` receipt. The instruction is journaled and sent only after the active prompt settles; it does not overlap `session/prompt` calls.
- Use `interrupt: true` only when interruption is explicitly required. It sends `session/cancel` first and the follow-up runs only after cancellation settles.
- OpenCode also advertises interim in-generation `_session/steering`, and the capability probe validates it. The supervisor still uses the serialized queue by default because queued semantics are easier to audit and reproduce.
- `worker_set_mode` is a compatibility name for selecting an advertised OpenCode primary agent (`pi-supervised`, `build`, `plan`, or another advertised agent). It is not a generic permission control and must not be treated as bypass.
- `worker_cancel` is non-resumable in the MVP. It invalidates pending requests, clears unsent queued instructions by default, and does not delete the journal or worktree.

## Models, effort, and agents

Do not hard-code or invent model identifiers. Model and effort values are validated against the live OpenCode session config catalog. Omit them unless the user asked; unsupported values fail rather than being silently reinterpreted.

Worker models are restricted by the Pi setting `opencodeSupervisor.providerPolicy` (`opencode-go-only` by default, or `zen-api-only`, or `both`; set in `~/.pi/agent/settings.json` or a trusted project's `.pi/settings.json`, then `/reload`). It classifies by the provider segment of the model id (`opencode-go/*` = subscription; everything else = Zen/API) and never hard-codes model names. Omitting `model` inherits a policy-compliant session default (a wrong-bucket default is corrected to a compliant advertised model); an explicit model from the wrong bucket is rejected. Always verify `model`/`providerPolicy` with `worker_status` before assuming which billing bucket a worker will use.

The default generated agent is `pi-supervised`. It asks before edits, shell commands, external directories, and network access, and denies nested subagents. Agent selection changes behavior; choose it deliberately and report the effective value.

## Credentials and configuration

Never place API keys or tokens in prompts, titles, tool arguments, generated OpenCode config, journal entries, or logs. Put worker credentials in `.pi-opencode-supervisor/env` or `~/.pi-opencode-supervisor/env`; the extension passes them to child processes without printing or journaling values. Prefer OpenCode's own authenticated state when already configured.

## Verification and operational discipline

- Independently inspect the worker worktree/diff or run checks outside worker control before trusting the result. Record the outcome with `worker_verify`.
- Treat the local journal as the operational source of truth. OpenCode transcript files are runtime details.
- If the supervisor restarts, active workers without a live runtime are marked `disconnected` and uncertain in-flight instructions are invalidated. Inspect before retrying or mutating their workspaces.
- Langfuse export is optional and disabled by default. Enable it only with explicit user approval because prompts/tool metadata may leave the machine.
