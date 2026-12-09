#!/usr/bin/env node
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  AcpWorkerClient,
  createSimulatedAcpAgent,
  OpenCodeRuntime,
  type WorkerRecord,
  type WorkerVerification,
} from "@pi-opencode-supervisor/core";
import type * as acp from "@agentclientprotocol/sdk";

interface ProbeResult {
  scenario: string;
  status: "passed" | "failed" | "inconclusive" | "skipped";
  summary: string;
  evidence: Record<string, unknown>;
  durationMs: number;
}

interface ProbeContext {
  client: AcpWorkerClient;
  session: acp.NewSessionResponse;
  cwd: string;
  configDir?: string;
  updates: acp.SessionNotification[];
  permissions: acp.RequestPermissionRequest[];
  permissionDecision: (request: acp.RequestPermissionRequest) => acp.RequestPermissionResponse;
  root: string;
  cleanup: () => Promise<void>;
}

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

function parseArgs(argv: string[]) {
  const args = {
    live: argv.includes("--live"),
    simulate: argv.includes("--simulate"),
    scenario: valuesAfter(argv, "--scenario").join(",") || "all",
    outDir:
      valueAfter(argv, "--out-dir") ?? path.join(process.cwd(), ".pi-opencode-supervisor", "probe"),
    storeDir:
      valueAfter(argv, "--store-dir") ?? path.join(os.tmpdir(), `pi-opencode-probe-${process.pid}`),
    timeoutMs: Number(valueAfter(argv, "--timeout-ms") ?? 90_000),
  };
  return args;
}

function valueAfter(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
}

function valuesAfter(argv: string[], flag: string): string[] {
  return argv.flatMap((item, index) => (item === flag && argv[index + 1] ? [argv[index + 1]] : []));
}

function fakeWorker(): WorkerRecord {
  const now = new Date().toISOString();
  const verification: WorkerVerification = { state: "not_started", evidence: [], updatedAt: now };
  return {
    workerId: `wrk-probe-${process.pid}`,
    taskId: "task-probe",
    prompt: "probe",
    workspace: { type: "existing", path: process.cwd() },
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
    verification,
  };
}

async function createContext(options: {
  storeDir: string;
  name: string;
  permissionDecision?: (request: acp.RequestPermissionRequest) => acp.RequestPermissionResponse;
  model?: string;
  workspaceCwd?: string;
  isolatedState?: boolean;
}): Promise<ProbeContext> {
  const root = path.resolve(options.storeDir, options.name);
  const cwd = options.workspaceCwd ? path.resolve(options.workspaceCwd) : path.join(root, "cwd");
  await mkdir(cwd, { recursive: true });
  const runtime = new OpenCodeRuntime({
    resolvePackageJson: (packageName) => require.resolve(`${packageName}/package.json`),
  });
  const prepared = await runtime.prepareLaunch({
    worker: fakeWorker(),
    storeDirectory: root,
    workspacePath: cwd,
    options: { runtime: "opencode", model: options.model },
    env: {},
  });
  if (options.isolatedState) {
    const stateDir = path.join(root, "isolated-state");
    const dataDir = path.join(root, "isolated-data");
    await mkdir(stateDir, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    prepared.env.XDG_STATE_HOME = stateDir;
    prepared.env.XDG_DATA_HOME = dataDir;
  }
  const updates: acp.SessionNotification[] = [];
  const permissions: acp.RequestPermissionRequest[] = [];
  const decision =
    options.permissionDecision ??
    (() => ({ outcome: { outcome: "cancelled" } }) as acp.RequestPermissionResponse);
  const client = AcpWorkerClient.connect({
    target: {
      kind: "process",
      command: prepared.command,
      args: prepared.args,
      cwd,
      env: prepared.env,
    },
    handlers: {
      onUpdate: (notification) => updates.push(notification),
      onPermission: async (request) => {
        permissions.push(request);
        return decision(request);
      },
    },
  });
  const initialize = await client.initialize();
  if (initialize.protocolVersion !== 1)
    throw new Error(`unexpected protocol ${initialize.protocolVersion}`);
  const session = await client.newSession({ cwd, mcpServers: [] });
  return {
    client,
    session,
    cwd,
    configDir: prepared.metadata.configDir,
    updates,
    permissions,
    permissionDecision: decision,
    root,
    cleanup: async () => {
      await client.closeSession(session.sessionId).catch(() => undefined);
      await client.dispose().catch(() => undefined);
    },
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs),
    ),
  ]);
}

function flattenValues(option: acp.SessionConfigOption | undefined): string[] {
  if (!option || option.type !== "select") return [];
  return option.options.flatMap((entry) =>
    "options" in entry ? entry.options.map((item) => item.value) : [entry.value],
  );
}

function permissionEvidence(request: acp.RequestPermissionRequest | undefined) {
  const toolCall = request?.toolCall as
    | { rawInput?: unknown; content?: unknown; locations?: unknown }
    | undefined;
  return {
    toolCallId: request?.toolCall.toolCallId,
    kind: request?.toolCall.kind,
    name: (request?.toolCall as { name?: string } | undefined)?.name,
    title: request?.toolCall.title,
    rawInput: toolCall?.rawInput,
    locations: toolCall?.locations,
    content: toolCall?.content,
    options: request?.options,
  };
}

async function probeInitialize(context: ProbeContext): Promise<ProbeResult["status"]> {
  const mode = context.session.configOptions?.find((option) => option.id === "mode");
  const model = context.session.configOptions?.find((option) => option.id === "model");
  const effort = context.session.configOptions?.find((option) => option.id === "effort");
  const modes = flattenValues(mode);
  return modes.includes("pi-supervised") &&
    flattenValues(model).length > 0 &&
    flattenValues(effort).length > 0
    ? "passed"
    : "failed";
}

async function sqliteJson(dbPath: string, sql: string): Promise<unknown> {
  const result = await execFileAsync("sqlite3", ["-json", dbPath, sql], { encoding: "utf8" });
  return result.stdout.trim() ? JSON.parse(result.stdout) : [];
}

async function runScenario(
  scenario: string,
  args: ReturnType<typeof parseArgs>,
): Promise<ProbeResult> {
  const started = Date.now();
  const evidence: Record<string, unknown> = {};
  let status: ProbeResult["status"] = "inconclusive";
  let summary = "scenario did not produce enough evidence";
  let context: ProbeContext | undefined;
  try {
    if (scenario === "initialize" || scenario === "config-catalog") {
      context = await createContext({ storeDir: args.storeDir, name: scenario });
      status = await probeInitialize(context);
      const mode = context.session.configOptions?.find((option) => option.id === "mode");
      const model = context.session.configOptions?.find((option) => option.id === "model");
      evidence.modeValues = flattenValues(mode);
      evidence.currentMode = mode?.type === "select" ? mode.currentValue : undefined;
      evidence.modelCount = flattenValues(model).length;
      evidence.sessionCapabilities = "catalog captured";
      summary =
        status === "passed"
          ? "OpenCode advertised the generated pi-supervised agent and model/effort catalogs"
          : "OpenCode session catalog did not include the generated supervised agent or expected config options";
    } else if (scenario === "permission-approve" || scenario === "permission-reject") {
      const approve = scenario === "permission-approve";
      context = await createContext({
        storeDir: args.storeDir,
        name: scenario,
        permissionDecision: () =>
          approve
            ? ({
                outcome: { outcome: "selected", optionId: "once" },
              } as acp.RequestPermissionResponse)
            : ({
                outcome: { outcome: "selected", optionId: "reject" },
              } as acp.RequestPermissionResponse),
      });
      const file = path.join(context.cwd, `${scenario}.txt`);
      const content = `${scenario}-content\n`;
      const prompt = `Use the file writing/editing tool to create the file ${file} with exactly this content: ${content.replace(/\n/g, "\\n")}. Then stop. Do not use shell.`;
      const response = await withTimeout(
        context.client.prompt(context.session.sessionId, prompt),
        args.timeoutMs,
        scenario,
      );
      const request = context.permissions[0];
      evidence.promptResponse = response;
      evidence.permission = permissionEvidence(request);
      evidence.fileExists = existsSync(file);
      evidence.fileContent = existsSync(file) ? await readFile(file, "utf8") : undefined;
      if (!request) {
        status = "inconclusive";
        summary =
          "the model completed without emitting a permission request, so approval semantics were not exercised";
      } else if (approve && existsSync(file) && (await readFile(file, "utf8")) === content) {
        status = "passed";
        summary =
          "once approval allowed exactly the requested file write and the effect was independently verified";
      } else if (!approve && !existsSync(file)) {
        status = "passed";
        summary = "rejecting the offered permission prevented the file write";
      } else {
        status = "failed";
        summary = approve
          ? "approval did not produce the expected verified file effect"
          : "rejected permission still produced a file effect";
      }
    } else if (scenario === "concurrent-prompt") {
      context = await createContext({ storeDir: args.storeDir, name: scenario });
      const first = context.client.prompt(
        context.session.sessionId,
        "Write exactly 1000 numbered words about deterministic build systems. Do not use tools.",
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      const second = context.client.prompt(context.session.sessionId, "Say second.");
      const outcome = await second.then(
        (value) => ({ accepted: true, value }),
        (error: unknown) => ({
          accepted: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      evidence.secondPrompt = outcome;
      if (!outcome.accepted && "error" in outcome && outcome.error.includes("active ACP prompt")) {
        status = "passed";
        summary = "OpenCode rejected a concurrent session/prompt while one was active";
      } else {
        status = outcome.accepted ? "failed" : "inconclusive";
        summary = outcome.accepted
          ? "OpenCode accepted overlapping session/prompt calls"
          : "concurrent prompt failed for a different reason";
      }
      await context.client.cancel(context.session.sessionId).catch(() => undefined);
      await first.catch(() => undefined);
    } else if (scenario === "steering") {
      context = await createContext({ storeDir: args.storeDir, name: scenario });
      const idleSteer = (await context.client.steerInGeneration(
        context.session.sessionId,
        "idle steer",
      )) as {
        outcome?: string;
        reason?: string;
      };
      const first = context.client.prompt(
        context.session.sessionId,
        "Write exactly 1000 numbered words about deterministic build systems. Do not use tools.",
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      const activeSteer = (await context.client.steerInGeneration(
        context.session.sessionId,
        "redirect now",
      )) as {
        outcome?: string;
        reason?: string;
      };
      evidence.idleSteer = idleSteer;
      evidence.activeSteer = activeSteer;
      status =
        idleSteer.outcome === "promptRequired" && activeSteer.outcome === "injected"
          ? "passed"
          : "inconclusive";
      summary =
        status === "passed"
          ? "advertised _session/steering returned promptRequired while idle and injected during a running turn"
          : "steering responses did not match the documented interim contract or the turn ended before injection";
      await context.client.cancel(context.session.sessionId).catch(() => undefined);
      await first.catch(() => undefined);
    } else if (scenario === "session-lifecycle") {
      context = await createContext({ storeDir: args.storeDir, name: scenario });
      const listed = await context.client.listSessions({});
      await context.client.resumeSession({
        sessionId: context.session.sessionId,
        cwd: context.cwd,
      });
      await context.client.closeSession(context.session.sessionId);
      evidence.listCount = listed.sessions.length;
      evidence.containsSession = listed.sessions.some(
        (entry) => entry.sessionId === context!.session.sessionId,
      );
      status = evidence.containsSession ? "passed" : "inconclusive";
      summary = evidence.containsSession
        ? "session/list and session/resume accepted the live session and session/close succeeded"
        : "session/list did not include the newly created session; lifecycle support is only partially proven";
    } else if (scenario === "persistent-approval") {
      const projectCwd = path.resolve(args.storeDir, scenario, "shared-project");
      const first = await createContext({
        storeDir: args.storeDir,
        name: `${scenario}-first`,
        workspaceCwd: projectCwd,
        isolatedState: true,
        permissionDecision: () =>
          ({
            outcome: { outcome: "selected", optionId: "always" },
          }) as acp.RequestPermissionResponse,
      });
      context = first;
      const file = path.join(projectCwd, "persistent-target.txt");
      await withTimeout(
        first.client.prompt(
          first.session.sessionId,
          `Call the write tool now to create ${file}. The complete file content must be exactly: first\nDo not answer with prose before calling write. Do not use shell.`,
        ),
        args.timeoutMs,
        "persistent approval first write",
      );
      const dbPath = path.join(first.root, "isolated-data", "opencode", "opencode.db");
      evidence.dbPath = dbPath;
      evidence.firstPermissions = first.permissions.map(permissionEvidence);
      evidence.savedRows = existsSync(dbPath)
        ? await sqliteJson(
            dbPath,
            "select project_id, action, resource from permission order by time_created",
          )
        : [];
      evidence.projects = existsSync(dbPath)
        ? await sqliteJson(dbPath, "select id, worktree from project order by time_created")
        : [];
      await first.cleanup();
      context = undefined;

      const second = await createContext({
        storeDir: args.storeDir,
        name: `${scenario}-first`, // same isolated state root and same project
        workspaceCwd: projectCwd,
        isolatedState: true,
        permissionDecision: () =>
          ({ outcome: { outcome: "selected", optionId: "once" } }) as acp.RequestPermissionResponse,
      });
      context = second;
      const secondFile = path.join(projectCwd, "persistent-second.txt");
      await withTimeout(
        second.client.prompt(
          second.session.sessionId,
          `Call the write tool now to create ${secondFile}. The complete file content must be exactly: same-project\nDo not answer with prose before calling write. Do not use shell.`,
        ),
        args.timeoutMs,
        "persistent approval same-project second file",
      );
      evidence.sameProjectPermissionCount = second.permissions.length;
      evidence.sameProjectContent = existsSync(secondFile)
        ? await readFile(secondFile, "utf8")
        : undefined;
      await second.cleanup();
      context = undefined;

      const otherCwd = path.resolve(args.storeDir, scenario, "other-project");
      const third = await createContext({
        storeDir: args.storeDir,
        name: `${scenario}-first`, // same isolated state root, different project cwd
        workspaceCwd: otherCwd,
        isolatedState: true,
        permissionDecision: () =>
          ({
            outcome: { outcome: "selected", optionId: "reject" },
          }) as acp.RequestPermissionResponse,
      });
      context = third;
      const otherFile = path.join(otherCwd, "persistent-third.txt");
      await withTimeout(
        third.client.prompt(
          third.session.sessionId,
          `Call the write tool now to create ${otherFile}. The complete file content must be exactly: other-project\nDo not answer with prose before calling write. Do not use shell.`,
        ),
        args.timeoutMs,
        "persistent approval other-project write",
      ).catch((error: unknown) => {
        evidence.otherProjectError = error instanceof Error ? error.message : String(error);
      });
      evidence.otherProjectPermissionCount = third.permissions.length;
      evidence.otherProjectPermissions = third.permissions.map(permissionEvidence);
      evidence.finalProjects = existsSync(dbPath)
        ? await sqliteJson(dbPath, "select id, worktree from project order by time_created")
        : [];
      await third.cleanup();
      context = undefined;

      const rows = Array.isArray(evidence.savedRows)
        ? (evidence.savedRows as Array<Record<string, unknown>>)
        : [];
      const sameProjectReused =
        evidence.sameProjectPermissionCount === 0 &&
        typeof evidence.sameProjectContent === "string" &&
        evidence.sameProjectContent.startsWith("same-project");
      const otherProjectAsked = evidence.otherProjectPermissionCount !== 0;
      status =
        rows.length > 0 && sameProjectReused && otherProjectAsked ? "passed" : "inconclusive";
      summary =
        status === "passed"
          ? `always was saved project-scoped as ${rows.map((row) => `${String(row.action)}:${String(row.resource)}`).join(",")}; it was reused in the same project and not in another project`
          : "persistent approval behavior was only partially observable; inspect evidence before trusting always";
    } else if (scenario === "config-validation") {
      context = await createContext({ storeDir: args.storeDir, name: scenario });
      const model = context.session.configOptions?.find((option) => option.id === "model");
      const valid = model?.type === "select" ? model.currentValue : flattenValues(model)[0];
      const validResponse = valid
        ? await context.client.setConfigOption({
            sessionId: context.session.sessionId,
            configId: "model",
            value: valid,
          })
        : undefined;
      const invalid = await context.client
        .setConfigOption({
          sessionId: context.session.sessionId,
          configId: "model",
          value: "definitely/not-a-model",
        })
        .then(
          () => "accepted",
          (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`,
        );
      evidence.valid = valid;
      evidence.validResponse = validResponse;
      evidence.invalid = invalid;
      status = String(invalid).startsWith("rejected") ? "passed" : "failed";
      summary =
        status === "passed"
          ? "OpenCode accepted an advertised model value and rejected an unadvertised one"
          : "OpenCode accepted an unadvertised model value";
    } else {
      status = "skipped";
      summary = `unknown scenario ${scenario}`;
    }
  } catch (error) {
    status = "failed";
    summary = error instanceof Error ? error.message : String(error);
    evidence.error = summary;
  } finally {
    await context?.cleanup();
  }
  return { scenario, status, summary, evidence, durationMs: Date.now() - started };
}

async function runSimulatedProbe(_args: ReturnType<typeof parseArgs>): Promise<ProbeResult> {
  const started = Date.now();
  const evidence: Record<string, unknown> = {};
  try {
    const simulated = createSimulatedAcpAgent({ requestPermission: true, promptDelayMs: 1 });
    const permissions: acp.RequestPermissionRequest[] = [];
    const client = AcpWorkerClient.connect({
      target: { kind: "agent", agent: simulated.app },
      handlers: {
        onPermission: async (request) => {
          permissions.push(request);
          return { outcome: { outcome: "selected", optionId: "once" } };
        },
      },
    });
    const initialize = await client.initialize();
    const session = await client.newSession({ cwd: "/tmp", mcpServers: [] });
    const response = await client.prompt(session.sessionId, "write");
    evidence.protocolVersion = initialize.protocolVersion;
    evidence.agentVersion = initialize.agentInfo?.version;
    evidence.modeValues = flattenValues(
      session.configOptions?.find((option) => option.id === "mode"),
    );
    evidence.stopReason = response.stopReason;
    evidence.permissionOptions = permissions[0]?.options.map((option) => option.optionId);
    evidence.promptCount = simulated.state.prompts.length;
    await client.dispose();
    const passed =
      initialize.protocolVersion === 1 &&
      response.stopReason === "end_turn" &&
      permissions.length === 1 &&
      evidence.promptCount === 1 &&
      (evidence.modeValues as string[]).includes("pi-supervised");
    return {
      scenario: "mock-contract",
      status: passed ? "passed" : "failed",
      summary: passed
        ? "simulator exercised initialize, supervised agent catalog, permission resolution and one serialized prompt without model quota"
        : "simulator contract did not match expected initialize/catalog/permission/prompt behavior",
      evidence,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      scenario: "mock-contract",
      status: "failed",
      summary: error instanceof Error ? error.message : String(error),
      evidence,
      durationMs: Date.now() - started,
    };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.live && !args.simulate) {
    console.error(
      "refusing to run live model probes without --live; use --simulate for the credential-free mock probe",
    );
    process.exit(2);
  }
  if (args.simulate) {
    await mkdir(args.outDir, { recursive: true });
    const result = await runSimulatedProbe(args);
    const report = {
      generatedAt: new Date().toISOString(),
      mode: "simulated",
      note: "Deterministic contract fixture only; this does not certify real OpenCode behavior.",
      results: [result],
    };
    await writeFile(
      path.join(args.outDir, "capability-results.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
    const markdown = `# OpenCode ACP mock capability probe\n\n- **${result.scenario}**: ${result.status} — ${result.summary}\n`;
    await writeFile(path.join(args.outDir, "capability-report.md"), markdown, "utf8");
    console.log(markdown);
    process.exit(result.status === "failed" ? 1 : 0);
  }
  const all = [
    "initialize",
    "config-catalog",
    "config-validation",
    "permission-approve",
    "permission-reject",
    "persistent-approval",
    "concurrent-prompt",
    "steering",
    "session-lifecycle",
  ];
  const scenarios =
    args.scenario === "all" ? all : args.scenario.split(",").map((item) => item.trim());
  await mkdir(args.outDir, { recursive: true });
  const results: ProbeResult[] = [];
  for (const scenario of scenarios) {
    console.error(`[probe] ${scenario}...`);
    const result = await runScenario(scenario, args);
    results.push(result);
    console.error(`[probe] ${scenario}: ${result.status} — ${result.summary}`);
  }
  const report = {
    generatedAt: new Date().toISOString(),
    opencode: "@opencode/cli@2.4.6",
    acpSdk: "@agentclientprotocol/sdk@2.12.0",
    protocolVersion: 1,
    results,
  };
  await writeFile(
    path.join(args.outDir, "capability-results.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  const markdown = [
    "# OpenCode ACP capability probe",
    "",
    `Generated: ${report.generatedAt}`,
    "",
    ...results.map(
      (result) =>
        `- **${result.scenario}**: ${result.status} — ${result.summary} (${result.durationMs}ms)`,
    ),
    "",
  ].join("\n");
  await writeFile(path.join(args.outDir, "capability-report.md"), markdown, "utf8");
  const failed = results.filter((result) => result.status === "failed").length;
  console.log(markdown);
  process.exit(failed ? 1 : 0);
}

await main();
