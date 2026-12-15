import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { RosterOverlay, type RosterPick } from "../ui/roster.js";
import {
  BACKEND_WORKER_COMMAND,
  BACKEND_WORKERS_COMMAND,
  declaredCommandBaseNames,
  GENERIC_WORKER_COMMAND,
  GENERIC_WORKERS_COMMAND,
  shouldClaimAlias,
} from "../coexistence.js";
import type { SupervisorRuntime } from "./runtime.js";
import { asViewerTheme, openWorkerViewer } from "./viewer-launcher.js";

/** Human-facing slash commands; these never bypass core use cases. */
export function registerWorkerCommands(pi: ExtensionAPI, runtime: SupervisorRuntime): void {
  const rosterHandler = async (_args: string, ctx: ExtensionContext) => {
    const manager = await runtime.ensureManager(ctx);
    if (ctx.mode !== "tui") {
      const workers = manager.listWorkers();
      const body = workers.length
        ? workers
            .map(
              (worker) =>
                `${worker.workerId}  ${worker.status.padEnd(18)}  opencode  ${worker.title ?? worker.prompt.slice(0, 60)}`,
            )
            .join("\n")
        : "No OpenCode workers recorded.";
      pi.sendMessage(
        { customType: "pi-opencode-worker-roster", content: body, display: true },
        { triggerTurn: false },
      );
      return;
    }
    for (;;) {
      const pick = await ctx.ui.custom<RosterPick | undefined>(
        (tui, theme, keybindings, done) =>
          new RosterOverlay(tui, asViewerTheme(theme), keybindings, manager, done, () =>
            ctx.sessionManager.getSessionId?.(),
          ),
        { overlay: true, overlayOptions: { anchor: "center", width: "80%", maxHeight: "60%" } },
      );
      if (!pick || pick.action === "close") return;
      if (pick.action === "view") await openWorkerViewer(ctx, manager, pick.workerId);
    }
  };

  pi.registerCommand(BACKEND_WORKERS_COMMAND, {
    description: "Interactive OpenCode worker roster",
    handler: rosterHandler,
  });

  const viewerHandler = async (args: string, ctx: ExtensionContext, commandName: string) => {
    const manager = await runtime.ensureManager(ctx);
    const workerId = args.trim();
    if (!workerId) {
      ctx.ui.notify(`usage: /${commandName} <workerId>`, "error");
      return;
    }
    if (!manager.getWorker(workerId)) {
      ctx.ui.notify(`unknown worker: ${workerId}`, "error");
      return;
    }
    if (ctx.mode !== "tui") {
      ctx.ui.notify(`/${commandName} requires interactive mode`, "error");
      return;
    }
    await openWorkerViewer(ctx, manager, workerId);
  };

  pi.registerCommand(GENERIC_WORKER_COMMAND, {
    description: "Open the live activity viewer for one worker: /worker <workerId>",
    handler: (args, ctx) => viewerHandler(args, ctx, GENERIC_WORKER_COMMAND),
  });
  pi.registerCommand(BACKEND_WORKER_COMMAND, {
    description: `Open the live activity viewer for one worker: /${BACKEND_WORKER_COMMAND} <workerId>`,
    handler: (args, ctx) => viewerHandler(args, ctx, BACKEND_WORKER_COMMAND),
  });

  // Claim the generic roster alias only when no peer declared it. Pi must
  // finish loading every plugin first, so this runs at session_start; the
  // backend-specific command above is always available. The claim happens
  // once per extension instance: session_start re-fires on /reload within
  // the same Pi process, where a repeated registration is a harmless
  // duplicate that Pi suffixes, but flag-guarding avoids the noise.
  let aliasClaimed = false;
  pi.on("session_start", () => {
    if (aliasClaimed) return;
    aliasClaimed = true;
    const claimed = declaredCommandBaseNames(pi.getCommands());
    if (shouldClaimAlias(claimed, GENERIC_WORKERS_COMMAND)) {
      pi.registerCommand(GENERIC_WORKERS_COMMAND, {
        description: "Interactive OpenCode worker roster",
        handler: rosterHandler,
      });
    }
  });
}
