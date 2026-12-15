# pi-opencode-supervisor

**Run a fleet of independent coding workers from inside [Pi](https://github.com/earendil-works/pi).** `@efrence/pi-opencode-supervisor` turns your Pi session into a supervisor that delegates implementation work to OpenCode workers (`opencode acp`) over the Agent Client Protocol — then watches them live, inspects their permission requests, steers them with serialized follow-ups, and wakes itself up when one of them needs attention.

You keep talking to Pi. The workers do the long-running work in isolated processes and git worktrees. Their transcripts and tool output never flood your supervisor's context — you see exactly what you ask for, when you ask for it.

## What you get

- **Delegate in natural language** — tell Pi what you want built; it spawns workers with self-contained prompts and optional model/effort/agent selection.
- **A live mission-control TUI** — an interactive roster plus a per-worker activity viewer with steering, cancellation, and permission answers.
- **Real permission control** — workers ask before they act. Inspect exact command/cwd/paths/diffs/raw input where OpenCode exposes them, then answer only one of the options the runtime actually offered.
- **Serialized supervision** — one active prompt per ACP session. Follow-up steering receives a truthful queued receipt; explicit interruption cancels first instead of overlapping turns.
- **Event-driven operation** — permission requests, terminal events, meaningful progress, inactivity, and heartbeat notifications wake the supervisor without shell sleep loops.
- **Crash-conscious operations** — every operational event lands in a restrictive local JSONL journal before use. Restart reconciliation is conservative: missing runtimes become disconnected and uncertain in-flight instructions are invalidated rather than replayed.
- **Optional Langfuse tracing** — redacted OTLP export, disabled by default and never part of the control path.

## Live UI inside Pi

| Command              | What it does                                      |
| -------------------- | ------------------------------------------------- |
| `/workers`           | interactive overlay with the live OpenCode roster |
| `/opencode-workers`  | alias for the same roster                         |
| `/worker <workerId>` | opens a worker's live activity viewer             |

In the viewer: `s` or `Enter` opens the steering composer, `p` opens the first open request, number keys select offered permission options, `d`/`c` cancel permission requests (`d` declines and `c` cancels input requests), `x` twice cancels the worker, `j`/`k` scroll, `g`/`End` jump to top/bottom, and `q` closes.

## How it works

Five ideas carry the architecture:

1. **Pi is the supervisor.** The primary model lives in Pi and receives compact notifications or details it explicitly requests.
2. **OpenCode remains the worker runtime.** The extension does not reimplement OpenCode's agent loop, tools, provider authentication, or permission engine.
3. **The local journal is the operational source of truth.** Append-only JSONL plus snapshots per project; verification and approval decisions are distinct durable facts.
4. **Detailed activity never enters supervisor context automatically.** `worker_activity` is explicit, bounded, and sequence-paginated.
5. **No hidden mutation of the user environment.** Supervised OpenCode configuration is generated per worker outside the worktree through `OPENCODE_CONFIG_DIR`; credential files are read locally and their values are never journaled or sent to Pi.

The core is domain-oriented and independent of Pi/process APIs. Pi-specific composition lives in the extension package. The originating design document is [`pi-opencode-supervisor-architecture-and-plan.md`](pi-opencode-supervisor-architecture-and-plan.md).

## Basic supervisor usage

You rarely call anything directly — you talk to Pi, and Pi uses these tools:

| Tool                         | Purpose                                                           |
| ---------------------------- | ----------------------------------------------------------------- |
| `worker_spawn`               | create or enqueue a worker and return `workerId` quickly          |
| `worker_list`                | compact roster without transcripts                                |
| `worker_status`              | truthful state, capabilities, queue, verification, and requests   |
| `worker_result`              | latest completed result, or current state if still active         |
| `worker_activity`            | bounded local events; enters context only when requested          |
| `worker_steer`               | queue follow-up guidance, or explicitly interrupt when requested  |
| `worker_cancel`              | cancel the active turn and invalidate its pending requests        |
| `worker_request`             | inspect exact structured permission/input details before deciding |
| `worker_respond`             | answer exactly one live permission request                        |
| `worker_answer`              | answer, decline, or cancel a structured input/elicitation request |
| `worker_set_mode`            | select an advertised OpenCode primary agent for the live session  |
| `worker_verify`              | record Pi's independent verification judgment                     |
| `worker_runtime_info`        | pinned runtime/version/resolution information without secrets     |
| `worker_runtime_diagnostics` | runtime diagnostics for a worker or the extension                 |

A bundled Pi skill (`supervise-opencode-worker`) teaches the supervisor the operational discipline out of the box: self-contained prompts, no sleep-polling, structured permission inspection, serialized steering semantics, credential boundaries, and independent verification.

## Requirements

- Pi 1.7.x with a configured provider for the supervisor model
- OpenCode 2.4.6, supplied by the package dependency `@opencode/cli@2.4.6`
- git (for isolated worktree workspaces)
- OpenCode credentials already configured through `opencode auth login` or provider environment variables

For development from source: Node.js `>=22.19.0` and pnpm 10.x.

## Load the extension in Pi

```bash
pi install npm:@efrence/pi-opencode-supervisor    # from npm — all projects
```

From a source checkout instead:

```bash
pi install ./packages/pi-extension -l    # project-local (this repo, requires trust approval)
pi install ./packages/pi-extension       # global (all projects)
```

The repo `.pi/settings.json` is already wired — open Pi inside the repo, approve trust, and the extension loads on its own. Use `/reload` after code edits. Quick check inside Pi: `> what worker_* tools do you have available?`

Pi also needs its own provider configured for the supervisor model, independent of worker authentication.

## OpenCode authentication and worker credentials

Workers use OpenCode's own provider authentication whenever possible. The extension resolves the pinned platform-native OpenCode binary directly, so installation does not depend on the `@opencode/cli` postinstall script being enabled.

For provider setups that need environment variables, the extension reads dotenv-style files so you never export keys per shell:

```bash
# ~/.pi-opencode-supervisor/env  (chmod 600, never commit)
OPENAI_API_KEY=<your-api-key>
# or ANTHROPIC_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, ...
```

`<project>/.pi-opencode-supervisor/env` overrides the home file; shell exports win over files; values are passed only to worker child processes and are never printed, journaled, included in prompts, or sent to the supervisor model. `OPENCODE_CONFIG_DIR` is reserved for generated supervised configuration.

## Worker models, effort, and agents

OpenCode exposes model and effort choices through the live ACP session configuration catalog. Do not hard-code or invent identifiers: values are validated against what the running OpenCode session advertises, and unsupported values fail rather than being silently reinterpreted. Omit `model` and `effort` unless the user asked for a specific selection.

The default generated primary agent is `pi-supervised`. It asks before edit, shell, external-directory, and network actions and denies nested subagents. `worker_set_mode` selects an advertised OpenCode primary agent such as `pi-supervised`, `build`, or `plan`; it is not a permission-bypass API.

Worker model billing is controlled by the Pi setting `opencodeSupervisor.providerPolicy` (not an environment variable). Set it in `~/.pi/agent/settings.json` for all projects, or in a trusted project's `.pi/settings.json` to override locally; run `/reload` after changing it:

```json
{ "opencodeSupervisor": { "providerPolicy": "opencode-go-only" } }
```

Values: `opencode-go-only` (default — only `opencode-go/*` subscription models), `zen-api-only` (only non-Go Zen/API providers), or `both` (no restriction). Classification is generic by the provider segment of the model id; no model names are hard-coded. If a spawn omits `model`, a session default from the wrong bucket is corrected to a compliant advertised model (same model-name suffix when available); an explicit model from the wrong bucket is rejected. Verify the outcome with `worker_status` (`model:` and `providerPolicy:` lines).

One operational caveat was verified live: changing the session model can update OpenCode's retained default model. The supervisor therefore treats model selection as an explicit user/worker choice rather than a probe or convenience mutation.

## Known limitations

Verified against real OpenCode 2.4.6 workers (evidence in [`docs/opencode-2.4.6-acp-capability-report.md`](docs/opencode-2.4.6-acp-capability-report.md)):

- structured permission approval and rejection flow end-to-end with independently verified file effects;
- concurrent prompts on one ACP session are rejected, while the supervisor's serialized queue prevents overlap;
- interim `_session/steering` is advertised and works, but normal supervisor guidance intentionally uses queue semantics for auditability;
- session list/resume/close are accepted by the pinned runtime;
- two workers can run concurrently in distinct git worktrees with independent permission routing;
- the packed extension resolves the platform-native OpenCode 2.4.6 binary even when package postinstall scripts are disabled.

With negative, incomplete, or deliberately conservative evidence:

- **cancellation is non-resumable** in this MVP;
- **active workers are not resumed after a Pi supervisor restart** — they are marked disconnected and uncertain in-flight instructions are invalidated;
- **persistent `always` approval is disabled by default** — an isolated-state probe showed OpenCode may persist it project-wide as `edit:*`, broader than the single displayed file; enable it only deliberately with `PI_OPENCODE_ALLOW_PERSISTENT_APPROVALS=1`;
- the automated persistent-approval probe remains model-dependent and inconclusive, so `always` is not treated as trustworthy by default;
- nested OpenCode delegation is denied in the default supervised profile;
- live behavior depends on the configured OpenCode provider/model and can consume model quota.

## Environment knobs

- `PI_OPENCODE_MAX_CONCURRENT_WORKERS` — maximum simultaneously live worker processes, default `2`.
- `PI_OPENCODE_ALLOW_PERSISTENT_APPROVALS` — set to `1` only if `always` permission options may ever be selected. Default is disabled.
- `PI_OPENCODE_PROGRESS_THROTTLE_MS` — throttle progress wakeups, default about 90 seconds.
- `PI_OPENCODE_HEARTBEAT_MS` — active-worker heartbeat interval, default 4 minutes; `0` disables.
- `PI_OPENCODE_LANGFUSE_ENABLED` — opt-in Langfuse export.
- `LANGFUSE_HOST`/`LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` — Langfuse connection settings.
- `PI_OPENCODE_LANGFUSE_EXPORT_PAYLOADS` — include redacted event payloads in exported spans. Payloads remain disabled otherwise.

## Validation and development

```bash
pnpm install
pnpm check       # format, lint and typecheck workspace
pnpm test        # unit tests
pnpm build       # sequential core -> vendor -> extension -> probe build
pnpm probe:mock  # deterministic no-quota contract probe
pnpm ready       # check, test and build
```

Live probes consume model quota. Run narrow scenarios explicitly:

```bash
cd packages/capability-probe
vp dlx tsx src/cli.ts --live --scenario initialize --store-dir /tmp/pi-oc-probe --out-dir /tmp/pi-oc-probe-out
vp dlx tsx src/cli.ts --live --scenario permission-approve --scenario permission-reject --store-dir /tmp/pi-oc-probe --out-dir /tmp/pi-oc-probe-out
vp dlx tsx src/cli.ts --simulate --store-dir /tmp/pi-oc-mock --out-dir /tmp/pi-oc-mock-out
```

`packages/pi-extension/vendor/core.mjs` is generated from the core package; regenerate it through the build or `scripts/sync-vendor.sh` and never edit it manually.

## Documentation

| Document                                                                                                                             | Topic                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| [`pi-opencode-supervisor-architecture-and-plan.md`](pi-opencode-supervisor-architecture-and-plan.md)                                 | original architecture, invariants, and implementation plan |
| [`docs/opencode-2.4.6-acp-capability-report.md`](docs/opencode-2.4.6-acp-capability-report.md)                                       | human-readable live capability validation summary          |
| [`docs/opencode-2.4.6-acp-capability-results.json`](docs/opencode-2.4.6-acp-capability-results.json)                                 | machine-readable probe evidence for OpenCode 2.4.6         |
| [`packages/pi-extension/skills/supervise-opencode-worker/SKILL.md`](packages/pi-extension/skills/supervise-opencode-worker/SKILL.md) | bundled operational guidance used by Pi                    |

## License

[MIT](LICENSE)
