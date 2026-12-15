import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { detectPeerSupervisor, resolveToolPrefix, type ToolPrefix } from "./coexistence.js";
import { registerWorkerCommands } from "./supervisor/commands.js";
import { NotificationCenter } from "./supervisor/notification-center.js";
import { SupervisorRuntime } from "./supervisor/runtime.js";
import { registerWorkerTools } from "./supervisor/tools.js";

/** Composition root for the Pi OpenCode supervisor interface. Wiring lives here; worker
 * orchestration invariants live in the core package. Tool registration is deferred to the
 * first `session_start`: by then every plugin has declared its commands, so coexistence
 * with other supervisors can prefix every tool (`opencode_worker_*`) instead of colliding
 * on the unprefixed names. Alone, the tools keep their unprefixed names. */
export default function piOpenCodeSupervisor(pi: ExtensionAPI): void {
  const runtime = new SupervisorRuntime();
  let toolPrefix: ToolPrefix | undefined;
  const notifications = new NotificationCenter(
    pi,
    () => runtime.manager,
    () => runtime.ctx,
    () => toolPrefix ?? "",
  );
  runtime.setWorkerEventHandler((event) => {
    void notifications.notifyImportant(event.workerId, event.type, event.data);
  });

  pi.on("session_start", async (_event, ctx) => {
    if (toolPrefix === undefined) {
      const peerPresent = detectPeerSupervisor(pi.getCommands(), pi.getAllTools());
      toolPrefix = resolveToolPrefix(peerPresent);
      registerWorkerTools(pi, runtime, toolPrefix);
    }
    runtime.ctx = ctx;
    const manager = await runtime.ensureManager(ctx);
    notifications.startInactivityMonitor(ctx);
    notifications.startHeartbeat();
    runtime.startRoster(ctx, manager);
  });

  pi.on("session_shutdown", async () => {
    notifications.stop();
    await runtime.shutdown();
  });

  registerWorkerCommands(pi, runtime);
}
