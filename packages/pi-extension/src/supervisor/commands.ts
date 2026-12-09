import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { RosterOverlay, type RosterPick } from "../ui/roster.js";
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

  pi.registerCommand("workers", {
    description: "Interactive OpenCode worker roster",
    handler: rosterHandler,
  });
  pi.registerCommand("opencode-workers", {
    description: "Interactive OpenCode worker roster",
    handler: rosterHandler,
  });

  pi.registerCommand("worker", {
    description: "Open the live activity viewer for one worker: /worker <workerId>",
    handler: async (args, ctx) => {
      const manager = await runtime.ensureManager(ctx);
      const workerId = args.trim();
      if (!workerId) {
        ctx.ui.notify("usage: /worker <workerId>", "error");
        return;
      }
      if (!manager.getWorker(workerId)) {
        ctx.ui.notify(`unknown worker: ${workerId}`, "error");
        return;
      }
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/worker requires interactive mode", "error");
        return;
      }
      await openWorkerViewer(ctx, manager, workerId);
    },
  });
}
