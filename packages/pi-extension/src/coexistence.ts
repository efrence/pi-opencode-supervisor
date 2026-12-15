/**
 * Coexistence with other Pi supervisors.
 *
 * Several supervisor plugins may run inside the same Pi session. They stay
 * independent (each keeps its own state directory and worker manager) and
 * cooperate only through harness-agnostic declarations:
 *
 *  - Tool names: when another supervisor is present, this extension prefixes
 *    its tools with `opencode_` (`opencode_worker_spawn`, `opencode_langfuse_export_status`,
 *    ...) so plugin load order can never cause a name collision. Alone, the
 *    names stay unprefixed (`worker_spawn`, `langfuse_export_status`).
 *  - Commands: this extension always declares its permanent
 *    `opencode-workers` / `opencode-worker` commands statically at load time.
 *    The generic `workers` / `worker` aliases are claimed in `session_start`
 *    only when no other plugin already declared them.
 *
 * Presence detection looks only at *declarations*, never at foreign harness
 * or vendor names: any other `<something>-workers` command means a peer
 * supervisor is loaded, and a statically registered `worker_spawn` tool is a
 * fallback signal for peers that register tools at load time. This is robust
 * to load order because every supervisor declares its own `*-workers`
 * command statically at load, before any `session_start` handler runs.
 * Tool registration is therefore deferred to the first `session_start`,
 * when all plugins have finished loading and the prefix can be resolved
 * exactly once.
 */

export const BACKEND_WORKERS_COMMAND = "opencode-workers";
export const BACKEND_WORKER_COMMAND = "opencode-worker";

/** Generic aliases claimed only when no plugin already provides them. */
export const GENERIC_WORKERS_COMMAND = "workers";
export const GENERIC_WORKER_COMMAND = "worker";

/** Tool-name prefix applied when another supervisor is present. */
export type ToolPrefix = "" | "opencode_";

export interface CommandLike {
  name: string;
}

export interface ToolLike {
  name: string;
}

/** Pi suffixes duplicate command names with `:N`; compare the declared base. */
export function baseCommandName(name: string): string {
  const index = name.indexOf(":");
  return index === -1 ? name : name.slice(0, index);
}

export function declaredCommandBaseNames(commands: readonly CommandLike[]): Set<string> {
  return new Set(commands.map((command) => baseCommandName(command.name)));
}

/**
 * A peer supervisor is present when a `*-workers` command other than our own
 * permanent `opencode-workers` is declared, or when a foreign peer statically
 * registered the unprefixed `worker_spawn` tool. The bare `workers` alias is
 * not peer evidence: it may be our own alias.
 */
export function detectPeerSupervisor(
  commands: readonly CommandLike[],
  tools: readonly ToolLike[] = [],
): boolean {
  for (const command of commands) {
    const base = baseCommandName(command.name);
    if (base !== BACKEND_WORKERS_COMMAND && base.endsWith("-workers")) return true;
  }
  return tools.some((tool) => tool.name === "worker_spawn");
}

/** Unprefixed alone; `opencode_`-prefixed in coinstallation so no name can collide. */
export function resolveToolPrefix(peerPresent: boolean): ToolPrefix {
  return peerPresent ? "opencode_" : "";
}

/** Map an unprefixed tool name to the name registered for this session. */
export function registeredToolName(prefix: ToolPrefix, base: string): string {
  return `${prefix}${base}`;
}

/**
 * Standalone aliases are claimed only when no plugin already declares them,
 * even as a `workers:N` suffixed variant created by Pi's duplicate handling.
 */
export function shouldClaimAlias(commandBaseNames: ReadonlySet<string>, alias: string): boolean {
  return !commandBaseNames.has(alias);
}
