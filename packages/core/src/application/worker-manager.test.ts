import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AcpWorkerClient,
  createSimulatedAcpAgent,
  type SimulatedAcpScenario,
} from "../infrastructure/acp/index.js";
import { RuntimeRegistry, type WorkerRuntime } from "../domain/runtime/types.js";
import { WorkerStore } from "../infrastructure/persistence/index.js";
import { WorkerManager, type WorkerClientFactory } from "./worker-manager.js";

function testRuntime(): WorkerRuntime {
  return {
    id: "opencode",
    displayName: "OpenCode test runtime",
    envPassthrough: [],
    configOptionAliases: { model: ["model"], mode: ["mode"], effort: ["effort"] },
    normalizeOptions: (input) => ({
      ...(typeof input === "object" && input ? input : {}),
      runtime: "opencode",
    }),
    prepareLaunch: async ({ workspacePath, options }) => ({
      command: "/bin/true",
      args: [],
      cwd: workspacePath,
      env: {},
      metadata: {
        runtime: "opencode",
        command: "/bin/true",
        args: [],
        commandResolution: "explicit",
        agent: options.agent ?? "pi-supervised",
        model: options.model,
        effort: options.effort,
        providerPolicy: options.providerPolicy ?? "opencode-go-only",
        envPassthrough: [],
        envKeys: [],
        configKeys: [],
        wireProtocolVersion: 1,
        credentialKinds: [],
        clientServices: "minimal",
        nestedDelegation: "disabled",
      },
    }),
    inferCapabilities: () => ({}),
  };
}

let directories: string[] = [];
let stores: WorkerStore[] = [];
let managers: WorkerManager[] = [];

afterEach(async () => {
  for (const manager of managers) await manager.shutdown().catch(() => undefined);
  managers = [];
  for (const store of stores) await store.close().catch(() => undefined);
  stores = [];
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
  directories = [];
});

async function setup(scenario: SimulatedAcpScenario, maxConcurrentWorkers = 1) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencode-worker-manager-test-"));
  directories.push(directory);
  const store = new WorkerStore({ directory });
  stores.push(store);
  await store.init();
  const simulated = createSimulatedAcpAgent(scenario);
  const clientFactory: WorkerClientFactory = (_target, handlers) =>
    AcpWorkerClient.connect({ target: { kind: "agent", agent: simulated.app }, handlers });
  const manager = new WorkerManager({
    store,
    clientFactory,
    maxConcurrentWorkers,
    idleRetentionMs: 20,
    runtimeRegistry: new RuntimeRegistry([testRuntime()], "opencode"),
  });
  managers.push(manager);
  return { manager, simulated, directory, store };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition timed out");
}

async function spawn(manager: WorkerManager, prompt = "initial") {
  return manager.spawnWorker({ prompt, cwd: "/tmp", workspacePolicy: "existing" });
}

describe("WorkerManager OpenCode instruction queue", () => {
  it("serializes queued steering behind the active prompt and reports truthful receipts", async () => {
    const { manager, simulated } = await setup({ promptDelayMs: 15, chunks: ["chunk"] });
    const worker = await spawn(manager);
    await waitForCondition(() => simulated.state.prompts.length === 1);
    const first = await manager.steerWorker(worker.workerId, "first follow-up");
    const second = await manager.steerWorker(worker.workerId, "second follow-up");
    expect(first.delivery).toBe("queued");
    expect(second.delivery).toBe("queued");
    expect(first.position).toBe(1);
    expect(second.position).toBe(2);
    await waitForCondition(() => simulated.state.prompts.length === 3);
    await manager.waitForIdle(worker.workerId);
    expect(simulated.state.prompts.map((prompt) => prompt.text)).toEqual([
      "initial",
      "first follow-up",
      "second follow-up",
    ]);
    expect(simulated.state.concurrentPromptRejections).toEqual([]);
    const final = manager.getWorker(worker.workerId);
    expect(final?.instructions.map((instruction) => instruction.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
  });

  it("supports explicit interrupt-and-follow-up without overlapping prompts", async () => {
    const { manager, simulated } = await setup({ neverFinish: true, chunks: [] });
    const worker = await spawn(manager);
    await waitForCondition(() => simulated.state.prompts.length === 1);
    const receipt = await manager.steerWorker(
      worker.workerId,
      "replacement",
      "interrupt-and-follow-up",
    );
    expect(receipt.delivery).toBe("interrupt-requested");
    expect(simulated.state.cancellations).toHaveLength(1);
    await waitForCondition(() => simulated.state.prompts.length === 2);
    expect(simulated.state.prompts.map((prompt) => prompt.text)).toEqual([
      "initial",
      "replacement",
    ]);
    expect(simulated.state.concurrentPromptRejections).toEqual([]);
  });

  it("rejects implicit interruption when no prompt is active", async () => {
    const { manager } = await setup({ promptDelayMs: 1, chunks: ["done"] });
    const worker = await spawn(manager);
    await manager.waitForIdle(worker.workerId);
    await expect(
      manager.steerWorker(worker.workerId, "too late", "interrupt-and-follow-up"),
    ).rejects.toThrow(/requires an active prompt/);
  });
});

describe("WorkerManager permission broker", () => {
  it("exposes structured operation details and allows exactly one offered decision", async () => {
    const { manager, simulated } = await setup({ requestPermission: true, promptDelayMs: 1 });
    const worker = await spawn(manager, "write");
    await waitForCondition(() => {
      return Boolean(
        manager
          .getWorker(worker.workerId)
          ?.pendingRequests.some((request) => request.state === "open"),
      );
    });
    const waiting = manager.getWorker(worker.workerId);
    const pending = waiting?.pendingRequests.find((request) => request.state === "open");
    expect(pending?.operation?.paths).toEqual(["/tmp/simulated.txt"]);
    expect(pending?.operation?.rawInputKnown).toBe(true);
    expect(pending?.operation?.materialScopeKnown).toBe(true);
    expect(pending?.options?.map((option) => option.optionId)).toEqual([
      "once",
      "always",
      "reject",
    ]);
    expect(simulated.state.permissionRequests).toHaveLength(1);

    await expect(
      manager.respondPermission(worker.workerId, pending!.requestId, "not-offered"),
    ).rejects.toThrow(/not offered/);
    await expect(
      manager.respondPermission(worker.workerId, pending!.requestId, "always"),
    ).rejects.toThrow(/persistent approvals/i);
    const outcomes = await Promise.allSettled([
      manager.respondPermission(worker.workerId, pending!.requestId, "once"),
      manager.respondPermission(worker.workerId, pending!.requestId, "once"),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    await waitForCondition(
      () => manager.getWorker(worker.workerId)?.pendingRequests[0]?.state === "answered",
    );
    const events = manager.workerActivity(worker.workerId).events;
    expect(events.some((event) => event.type === "approval_decision_intent")).toBe(true);
    expect(events.some((event) => event.type === "approval_decision_dispatch")).toBe(true);
  });

  it("marks nested permission requests without treating them as independent authority", async () => {
    const { manager } = await setup({
      requestPermission: true,
      nestedPermission: true,
      promptDelayMs: 1,
    });
    const worker = await spawn(manager, "nested write");
    await waitForCondition(() =>
      Boolean(
        manager
          .getWorker(worker.workerId)
          ?.pendingRequests.some((request) => request.state === "open"),
      ),
    );
    const pending = manager.getWorker(worker.workerId)?.pendingRequests[0];
    expect(pending?.nested).toBe(true);
    expect(pending?.summary).toContain("nested subagent");
    await manager.respondPermission(worker.workerId, pending!.requestId, "once");
    await waitForCondition(
      () => manager.getWorker(worker.workerId)?.pendingRequests[0]?.state === "answered",
    );
  });
});

describe("WorkerManager cancellation and reconciliation", () => {
  it("cancels active work and clears unsent queued instructions by default", async () => {
    const { manager, simulated } = await setup({ neverFinish: true, chunks: [] });
    const worker = await spawn(manager, "long");
    await waitForCondition(() => simulated.state.prompts.length === 1);
    await manager.steerWorker(worker.workerId, "unsent");
    await manager.cancelWorker(worker.workerId);
    const final = await manager.waitForWorker(worker.workerId, 3000);
    expect(final.status).toBe("cancelled");
    expect(simulated.state.prompts).toHaveLength(1);
    const instructions = manager.getWorker(worker.workerId)?.instructions ?? [];
    expect(instructions.map((instruction) => instruction.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
  });

  it("reconciles active journal records as disconnected instead of replaying uncertain work", async () => {
    const { manager, directory, store } = await setup({ neverFinish: true, chunks: [] });
    const worker = await spawn(manager, "long");
    await waitForCondition(() => manager.getWorker(worker.workerId)?.status === "running");
    await manager.shutdown();
    managers = managers.filter((item) => item !== manager);
    await store.close();

    const reopenedStore = new WorkerStore({ directory });
    stores.push(reopenedStore);
    await reopenedStore.init();
    const reopened = new WorkerManager({ store: reopenedStore });
    managers.push(reopened);
    await reopened.reconcile();
    const reconciled = reopened.getWorker(worker.workerId);
    expect(reconciled?.status).toBe("disconnected");
    expect(
      reconciled?.instructions.some((instruction) => instruction.status === "invalidated"),
    ).toBe(true);
  });
});

describe("WorkerManager provider policy", () => {
  async function spawnWithLaunch(
    manager: WorkerManager,
    launch: Record<string, unknown>,
    prompt = "initial",
  ) {
    return manager.spawnWorker({
      prompt,
      cwd: "/tmp",
      workspacePolicy: "existing",
      launch: launch as never,
    });
  }

  it("corrects a non-Go session default to the same-suffix Go model by default", async () => {
    const { manager, simulated } = await setup({ chunks: ["done"] });
    const worker = await spawnWithLaunch(manager, {});
    await manager.waitForIdle(worker.workerId);
    const final = manager.getWorker(worker.workerId);
    expect(final?.effectiveConfig?.providerPolicy).toBe("opencode-go-only");
    expect(final?.effectiveConfig?.model).toBe("opencode-go/test-model");
    expect(simulated.state.configValues).toContainEqual(
      expect.objectContaining({ configId: "model", value: "opencode-go/test-model" }),
    );
  });

  it("rejects an explicit model from the wrong bucket under the default policy", async () => {
    const { manager } = await setup({ chunks: ["done"] });
    const worker = await spawnWithLaunch(manager, { model: "opencode/test-free" });
    await waitForCondition(() => manager.getWorker(worker.workerId)?.status === "failed");
    const final = manager.getWorker(worker.workerId);
    expect(final?.status).toBe("failed");
    expect(final?.error?.message).toMatch(/violates provider policy opencode-go-only/);
    expect(final?.error?.message).toMatch(/opencodeSupervisor\.providerPolicy/);
  });

  it("leaves explicit and default models untouched under both", async () => {
    const { manager, simulated } = await setup({ chunks: ["done"] });
    const worker = await spawnWithLaunch(manager, {
      providerPolicy: "both",
      model: "opencode/test-free",
    });
    await manager.waitForIdle(worker.workerId);
    expect(manager.getWorker(worker.workerId)?.effectiveConfig?.model).toBe("opencode/test-free");
    expect(simulated.state.configValues).toContainEqual(
      expect.objectContaining({ configId: "model", value: "opencode/test-free" }),
    );
  });

  it("corrects a Go session default to a Zen/API model under zen-api-only", async () => {
    const { manager } = await setup({
      chunks: ["done"],
      currentModel: "opencode-go/test-model",
    });
    const worker = await spawnWithLaunch(manager, { providerPolicy: "zen-api-only" });
    await manager.waitForIdle(worker.workerId);
    expect(manager.getWorker(worker.workerId)?.effectiveConfig?.model).toBe(
      "ollama-cloud/test-model",
    );
  });

  it("fails closed when no advertised model satisfies the policy", async () => {
    const { manager } = await setup({
      chunks: ["done"],
      currentModel: "opencode/shared",
      models: ["opencode/shared"],
    });
    const worker = await spawnWithLaunch(manager, {});
    await waitForCondition(() => manager.getWorker(worker.workerId)?.status === "failed");
    expect(manager.getWorker(worker.workerId)?.error?.message).toMatch(
      /advertises no compliant model/,
    );
  });
});
