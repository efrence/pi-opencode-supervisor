# pi-opencode-supervisor

Pi extension for supervising independent OpenCode coding workers over ACP v1. Pi remains the supervisory agent; OpenCode workers run in separate `opencode acp` processes, normally in independent git worktrees.

## Status

This is an OpenCode-only MVP implementation of the architecture in `pi-opencode-supervisor-architecture-and-plan.md`.

Implemented and verified locally:

- OpenCode pinned to `@opencode/cli@2.4.6` and ACP SDK `@agentclientprotocol/sdk@2.12.0` with ACP wire protocol v1.
- Direct native-package executable resolution when pnpm blocks the `@opencode/cli` postinstall script.
- Generated per-worker OpenCode configuration through `OPENCODE_CONFIG_DIR`, outside the worker worktree.
- Default `pi-supervised` primary agent that asks before edit/shell/external-directory/network actions and denies nested subagents.
- One ACP process per worker and one active prompt per ACP session.
- Serialized instruction queue with truthful `delivery: "queued"` steering receipts; explicit `interrupt-and-follow-up` uses cancellation first.
- Structured permission inspection with command/cwd/paths/resources/diff/raw details where OpenCode exposes them.
- Atomic decision intent + dispatch journaling, runtime/session/request revision validation, stale response rejection, and runtime-loss invalidation.
- Independent git worktrees with branch/base commit metadata.
- Worker roster `/workers` and live viewer `/worker <workerId>`.
- JSONL journal + snapshot, conservative restart reconciliation, and optional Langfuse export.
- Credential-free mock capability probe plus live probes for initialize/catalog/config validation/concurrency/steering/lifecycle/permission approval/permission rejection.
- Packed installation validated outside this checkout with npm scripts disabled; the platform-native OpenCode 2.4.6 binary resolves directly.
- Two-worker live validation passed with distinct worktrees/branches, overlapping runtimes, independent permission routing, and independently verified output files.

Current MVP limits:

- Cancellation is non-resumable.
- Active workers are not resumed after a Pi supervisor restart; they are marked `disconnected` and uncertain in-flight instructions are invalidated.
- Persistent approvals are disabled unless explicitly enabled by the operator.
- Nested OpenCode delegation is denied by default.
- Live behavior depends on the configured OpenCode provider/model and can consume model quota.

## Requirements

- Node.js 22.19 or newer.
- pnpm 10.22 or newer for development.
- Pi 1.7 or newer.
- OpenCode 2.4.6. The package depends on `@opencode/cli@2.4.6` and resolves its platform-native binary directly; the legacy `opencode-ai` package is not used.
- OpenCode credentials already configured through `opencode auth login` or provider environment variables.

## Install for development

```sh
pnpm install
pnpm check
pnpm test
pnpm build
```

The repository's `.pi/settings.json` points Pi at `packages/pi-extension` for local development.

## Worker credentials

The extension reads key/value files without printing, journaling, or sending their values to the supervisor model:

- `~/.pi-opencode-supervisor/env`
- `<project>/.pi-opencode-supervisor/env`

Example keys depend on your OpenCode provider, for example `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. Do not commit these files. Values already present in the parent environment take precedence. `OPENCODE_CONFIG_DIR` is deliberately reserved for the generated supervised config.

## Environment knobs

- `PI_OPENCODE_MAX_CONCURRENT_WORKERS` — maximum simultaneously live worker processes, default `2`.
- `PI_OPENCODE_ALLOW_PERSISTENT_APPROVALS` — set to `1` only if `always` permission options may ever be selected. Default is disabled.
- `PI_OPENCODE_PROGRESS_THROTTLE_MS` — throttle progress wakeups, default about 90 seconds.
- `PI_OPENCODE_HEARTBEAT_MS` — active-worker heartbeat interval, default 4 minutes; `0` disables.
- `PI_OPENCODE_LANGFUSE_ENABLED` — opt-in Langfuse export.
- `LANGFUSE_HOST`/`LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` — Langfuse connection settings.
- `PI_OPENCODE_LANGFUSE_EXPORT_PAYLOADS` — include redacted event payloads in exported spans. Payloads remain disabled otherwise.

## Using the supervisor

Ask Pi to delegate work, or use the `supervise-opencode-worker` skill guidance. The principal tools are:

- `worker_spawn` — enqueue/start a worker, normally in an isolated git worktree.
- `worker_status` / `worker_list` / `worker_result` — inspect truthful worker state and outcomes.
- `worker_activity` — bounded journal inspection with sequence cursors.
- `worker_steer` — queue follow-up guidance; `interrupt: true` is explicit cancel-and-follow-up.
- `worker_request` — inspect exact pending permission/input request details.
- `worker_respond` / `worker_answer` — decide exactly one live request using offered options only.
- `worker_set_mode` — select an advertised OpenCode primary agent; this is not a permission bypass API.
- `worker_verify` — record Pi's independent verification judgment.
- `worker_runtime_info` / `worker_runtime_diagnostics` — inspect runtime resolution and health without secrets.

TUI commands:

- `/workers` — interactive roster.
- `/worker <workerId>` — live worker viewer with steering and request controls.

## Capability probes

Live probes consume model quota. Run all or selected scenarios:

```sh
cd packages/capability-probe
vp dlx tsx src/cli.ts --live --scenario initialize --store-dir /tmp/pi-oc-probe --out-dir /tmp/pi-oc-probe-out
vp dlx tsx src/cli.ts --live --scenario permission-approve --scenario permission-reject --store-dir /tmp/pi-oc-probe --out-dir /tmp/pi-oc-probe-out
vp dlx tsx src/cli.ts --simulate --store-dir /tmp/pi-oc-mock --out-dir /tmp/pi-oc-mock-out
```

Validated in this workspace on OpenCode 2.4.6:

- initialize/catalog: passed;
- config validation: passed;
- concurrent prompt rejection: passed;
- interim `_session/steering`: passed;
- session lifecycle: passed;
- permission approval with independent file verification: passed;
- permission rejection without file effect: passed.

The probes also exposed an important operational fact: changing the session model can update OpenCode's retained default model. The config validation probe therefore validates the current advertised value rather than switching to an arbitrary model.

## Validation notes

The central live milestone passed end-to-end in this workspace: Pi/core manager -> real OpenCode ACP process -> isolated git worktree -> structured permission request -> `once` approval -> independently verified file content. A separate two-worker live run passed with both runtimes concurrently live, distinct branches/worktrees, two independent permission approvals, and exact output files.

Persistent `always` approval remains deliberately conservative. A manual isolated-state probe of OpenCode 2.4.6 showed that selecting `Always allow` for a write/edit request persisted a database row scoped by `project_id` with `action=edit` and `resource=*`. Because the generated supervised permission rule uses `*`, that can become broader than the single file shown in the ACP request. The automated persistent-approval probe is model-dependent and remained inconclusive in repeated free-model runs; therefore `always` stays disabled by default and should only be enabled deliberately through `PI_OPENCODE_ALLOW_PERSISTENT_APPROVALS=1`.

The deterministic `mock-contract` probe validates initialize/catalog/permission/serialization behavior without model quota; it is a contract fixture and does not certify the real OpenCode runtime.

## Security model notes

- The supervisor uses a minimal ACP client surface: it does not expose host filesystem or terminal client capabilities to OpenCode.
- Generated OpenCode config is outside the worker worktree and rejects secret-looking keys.
- Worker env files are local-only credential input; values are never included in tool details, journals, prompts, logs, or telemetry.
- Only permission options offered by the live OpenCode runtime are accepted.
- Persistent approvals are operator-gated and off by default; OpenCode may save them project-wide as `edit:*`, not merely for the displayed file.
- A request that survives runtime loss is invalidated rather than replayed into a replacement runtime.
- The journal store uses restrictive file permissions and a writer lock to avoid multiple concurrent supervisor writers.

## Repository commands

```sh
pnpm check   # format, lint and typecheck workspace
pnpm test    # unit tests
pnpm build   # sequential core -> vendor -> extension -> probe build
pnpm probe:mock # deterministic no-quota contract probe
pnpm ready   # check, test and build
```

`packages/pi-extension/vendor/core.mjs` is generated; do not edit it manually.
