import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { WorkerRecord } from "../../domain/worker/types.js";
import {
  assertNonSecretOpenCodeConfig,
  defaultSupervisedOpenCodeConfig,
  OpenCodeRuntime,
} from "./opencode-runtime.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

function worker(): WorkerRecord {
  const now = new Date().toISOString();
  return {
    workerId: "wrk-test",
    taskId: "task-test",
    title: "test",
    prompt: "test",
    workspace: { type: "existing", path: "/tmp" },
    status: "starting",
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    eventSequence: 0,
    pendingRequests: [],
    instructions: [],
    capabilities: {} as never,
    launch: { runtime: "opencode" } as never,
    artifacts: [],
    verification: { state: "not_started", evidence: [], updatedAt: now },
  };
}

describe("OpenCodeRuntime configuration", () => {
  it("generates a controlled pi-supervised config outside the worktree", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "opencode-runtime-test-"));
    directories.push(directory);
    const runtime = new OpenCodeRuntime({ expectedVersion: "2.4.6" });
    const prepared = await runtime.prepareLaunch({
      worker: worker(),
      storeDirectory: directory,
      workspacePath: "/tmp",
      options: { command: "/bin/echo", model: "provider/model", agent: "pi-supervised" },
      env: {},
    });
    expect(prepared.command).toBe("/bin/echo");
    expect(prepared.args).toEqual(["acp"]);
    expect(prepared.env.OPENCODE_CONFIG_DIR).toBe(prepared.metadata.configDir);
    expect(prepared.metadata.commandResolution).toBe("explicit");
    expect(prepared.metadata.configDir!.startsWith(directory)).toBe(true);
    const config = JSON.parse(await readFile(prepared.metadata.configPath!, "utf8")) as Record<
      string,
      unknown
    >;
    expect(config.default_agent).toBe("pi-supervised");
    expect(config.update).toBe("disable");
  });

  it("rejects secret-looking generated config keys", () => {
    expect(() => assertNonSecretOpenCodeConfig({ provider: { apiKey: "x" } })).toThrow(
      /secret-bearing/,
    );
  });

  it("keeps nested subagents denied by default in the supervised profile", () => {
    const config = defaultSupervisedOpenCodeConfig("disabled") as {
      agents: { "pi-supervised": { permissions: Array<{ action: string; effect: string }> } };
    };
    const subagent = config.agents["pi-supervised"].permissions.find(
      (rule) => rule.action === "subagent",
    );
    expect(subagent?.effect).toBe("deny");
  });
});
