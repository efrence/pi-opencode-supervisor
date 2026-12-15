import { createRequire } from "node:module";
import * as acp from "@agentclientprotocol/sdk";
import { execFile, spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { appendFile, chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { createHash } from "node:crypto";
import os from "node:os";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
// src/domain/worker/capabilities.ts
const workerStatuses = [
	"queued",
	"starting",
	"running",
	"idle",
	"waiting_permission",
	"waiting_input",
	"completed",
	"failed",
	"cancelled",
	"disconnected"
];
const activeWorkerStatuses = /* @__PURE__ */ new Set([
	"queued",
	"starting",
	"running",
	"idle",
	"waiting_permission",
	"waiting_input"
]);
const terminalWorkerStatuses = /* @__PURE__ */ new Set([
	"completed",
	"failed",
	"cancelled"
]);
const unverifiedCapabilities = () => ({
	steering: "unverified",
	queuedSteering: "supported",
	cancellation: "unverified",
	continueSession: "unverified",
	resume: "unverified",
	close: "unverified",
	load: "unverified",
	list: "unverified",
	questions: "unverified",
	permissionRequests: "unverified",
	nestedSubagents: "unverified",
	usageReporting: "unverified",
	configUpdates: "unverified"
});
// src/domain/worker/outcome.ts
const initialVerification = (at) => ({
	state: "not_started",
	evidence: [],
	updatedAt: at
});
// src/domain/worker/events.ts
const workerEventTypes = [
	"worker_registered",
	"worker_status_changed",
	"worker_patch",
	"worker_queued",
	"worker_started",
	"worker_idle",
	"worker_reopened",
	"acp_initialized",
	"acp_config_applied",
	"acp_config_update",
	"acp_session_started",
	"acp_update",
	"acp_prompt_finished",
	"acp_request_opened",
	"acp_request_closed",
	"approval_decision_intent",
	"approval_decision_dispatch",
	"instruction_queued",
	"instruction_dispatched",
	"instruction_completed",
	"instruction_failed",
	"instruction_cancelled",
	"instruction_invalidated",
	"worker_cancel_sent",
	"worker_completed",
	"worker_failed",
	"worker_cancelled",
	"worker_disconnected",
	"worker_reconciled",
	"worker_runtime_closed",
	"verification_started",
	"verification_completed"
];
// src/domain/worker/provider-policy.ts
/** Provider bucket that uses the OpenCode Go subscription instead of
* pay-as-you-go Zen/API billing. This is the only provider id named by the
* policy; model names are never hard-coded. */
const SUBSCRIPTION_PROVIDER_ID = "opencode-go";
const PROVIDER_POLICIES = [
	"opencode-go-only",
	"zen-api-only",
	"both"
];
/** Safe default: workers must not silently spend Zen/API credits. */
const DEFAULT_PROVIDER_POLICY = "opencode-go-only";
function isProviderPolicy(value) {
	return typeof value === "string" && PROVIDER_POLICIES.includes(value);
}
function parseProviderPolicy(value) {
	if (value === void 0) return DEFAULT_PROVIDER_POLICY;
	if (isProviderPolicy(value)) return value;
	throw new Error(`invalid provider policy ${JSON.stringify(value)}; expected one of: ${PROVIDER_POLICIES.join(", ")}`);
}
/** Provider id of a `<provider>/<model>` identifier, or undefined when the
* value is not a provider-qualified model id. */
function modelProviderId(model) {
	if (!model) return void 0;
	const slash = model.indexOf("/");
	if (slash <= 0 || slash === model.length - 1) return void 0;
	return model.slice(0, slash);
}
function modelNameSuffix(model) {
	if (!model) return void 0;
	const slash = model.indexOf("/");
	if (slash < 0 || slash === model.length - 1) return void 0;
	return model.slice(slash + 1);
}
function modelSatisfiesProviderPolicy(model, policy) {
	if (policy === "both") return true;
	const providerId = modelProviderId(model);
	if (providerId === void 0) return false;
	return policy === "opencode-go-only" ? providerId === SUBSCRIPTION_PROVIDER_ID : providerId !== SUBSCRIPTION_PROVIDER_ID;
}
/**
* Pick a policy-compliant fallback from the models advertised by a live
* session. Preference order is purely algorithmic:
* 1. same model-name suffix under an allowed provider (e.g. only the
*    provider segment changes),
* 2. first advertised model in the allowed bucket.
*/
function selectPolicyCompliantModel(currentValue, advertisedValues, policy) {
	if (policy === "both") return currentValue;
	const compliant = advertisedValues.filter((value) => modelSatisfiesProviderPolicy(value, policy));
	if (compliant.length === 0) return void 0;
	const suffix = modelNameSuffix(currentValue);
	if (suffix) {
		const sameSuffix = compliant.find((value) => modelNameSuffix(value) === suffix);
		if (sameSuffix) return sameSuffix;
	}
	return compliant[0];
}
// src/domain/runtime/types.ts
var RuntimeRegistry = class {
	defaultRuntime;
	runtimes = /* @__PURE__ */ new Map();
	constructor(runtimes = [], defaultRuntime = "opencode") {
		this.defaultRuntime = defaultRuntime;
		for (const runtime of runtimes) this.register(runtime);
	}
	register(runtime) {
		this.runtimes.set(runtime.id, runtime);
	}
	resolve(id) {
		const runtime = this.runtimes.get(id ?? this.defaultRuntime);
		if (!runtime) throw new Error(`unknown worker runtime: ${id ?? this.defaultRuntime}`);
		return runtime;
	}
	ids() {
		return [...this.runtimes.keys()];
	}
};
// src/shared/json.ts
function jsonClone(value) {
	if (value === void 0) return value;
	return JSON.parse(JSON.stringify(value));
}
function errorInfo(error) {
	if (error instanceof Error) {
		const coded = error;
		return {
			message: error.message,
			code: coded.code
		};
	}
	if (typeof error === "object" && error !== null) {
		const obj = error;
		return {
			message: typeof obj.message === "string" ? obj.message : JSON.stringify(error),
			code: typeof obj.code === "string" || typeof obj.code === "number" ? obj.code : void 0,
			details: error
		};
	}
	return { message: String(error) };
}
function isoNow() {
	return (/* @__PURE__ */ new Date()).toISOString();
}
function newId(prefix) {
	return `${prefix}_${Date.now().toString(36)}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}
function safeUrlHost(value) {
	if (!value) return void 0;
	try {
		return new URL(value).host;
	} catch {
		return;
	}
}
function byteLength(value) {
	return Buffer.byteLength(value, "utf8");
}
/** Bound JSON-like values before they enter the local journal. */
function capJsonValue(value, maxStringBytes = 16384, depth = 0) {
	if (typeof value === "string") {
		if (byteLength(value) <= maxStringBytes) return value;
		let end = Math.max(0, value.length - 1);
		while (end > 0 && byteLength(value.slice(0, end)) > maxStringBytes) end = Math.floor(end * .8);
		const sliced = value.slice(0, end);
		return `${sliced}…[truncated ${byteLength(value) - byteLength(sliced)} bytes]`;
	}
	if (Array.isArray(value)) {
		const capped = value.slice(0, 200).map((entry) => capJsonValue(entry, maxStringBytes, depth + 1));
		if (value.length > 200) capped.push(`[truncated ${value.length - 200} array entries]`);
		return capped;
	}
	if (value && typeof value === "object") {
		if (depth >= 12) return "[max-depth]";
		const out = {};
		for (const [key, entry] of Object.entries(value).slice(0, 200)) out[key] = capJsonValue(entry, maxStringBytes, depth + 1);
		return out;
	}
	return value;
}
function redactJsonValue(value, depth = 0) {
	const sensitive = /api[-_]?key|secret|token|password|credential|authorization|auth[-_]?token/i;
	if (Array.isArray(value)) return value.map((entry) => redactJsonValue(entry, depth + 1));
	if (value && typeof value === "object") {
		if (depth >= 12) return "[max-depth]";
		const out = {};
		for (const [key, entry] of Object.entries(value)) out[key] = sensitive.test(key) ? "[redacted]" : redactJsonValue(entry, depth + 1);
		return out;
	}
	return value;
}
// src/infrastructure/acp/process.ts
var AcpProcess = class AcpProcess {
	child;
	stream;
	exit;
	stderrText = "";
	stderrTruncated = false;
	stderrLimitBytes;
	constructor(child, stderrLimitBytes) {
		this.child = child;
		this.stderrLimitBytes = stderrLimitBytes;
		if (!child.stdin || !child.stdout) throw new Error("ACP child process requires piped stdin/stdout");
		const input = Writable.toWeb(child.stdin);
		const output = Readable.toWeb(child.stdout);
		this.stream = acp.ndJsonStream(input, output);
		child.stderr?.on("data", (chunk) => this.captureStderr(String(chunk)));
		this.exit = new Promise((resolve) => {
			let settled = false;
			const finish = (value) => {
				if (settled) return;
				settled = true;
				resolve(value);
			};
			child.once("error", (error) => finish({
				code: null,
				signal: null,
				error
			}));
			child.once("exit", (code, signal) => finish({
				code,
				signal
			}));
		});
	}
	static spawn(options) {
		const child = spawn(options.command, options.args, {
			cwd: options.cwd,
			env: options.env,
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			],
			detached: process.platform !== "win32"
		});
		return new AcpProcess(child, options.stderrLimitBytes ?? 65536);
	}
	get pid() {
		return this.child.pid;
	}
	get stderr() {
		return {
			text: this.stderrText,
			truncated: this.stderrTruncated
		};
	}
	async dispose(timeoutMs = 1500) {
		if (this.child.exitCode !== null || this.child.signalCode !== null) return;
		try {
			this.child.stdin?.end();
		} catch {}
		this.kill("SIGTERM");
		if (!await Promise.race([this.exit.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs))]) && this.child.exitCode === null && this.child.signalCode === null) {
			this.kill("SIGKILL");
			await Promise.race([this.exit, new Promise((resolve) => setTimeout(resolve, 250))]);
		}
		try {
			this.child.stdin?.destroy();
			this.child.stdout?.destroy();
			this.child.stderr?.destroy();
		} catch {}
	}
	kill(signal) {
		try {
			if (process.platform !== "win32" && this.child.pid) process.kill(-this.child.pid, signal);
			else this.child.kill(signal);
		} catch {
			try {
				this.child.kill(signal);
			} catch {}
		}
	}
	captureStderr(chunk) {
		const remaining = this.stderrLimitBytes - this.stderrText.length;
		if (remaining > 0) this.stderrText += chunk.slice(0, remaining);
		if (chunk.length > remaining) this.stderrTruncated = true;
	}
};
// src/infrastructure/acp/client.ts
function defaultClientCapabilities() {
	return {
		fs: {
			readTextFile: false,
			writeTextFile: false
		},
		terminal: false,
		auth: { terminal: false },
		elicitation: { form: {} },
		plan: {},
		session: { notices: {} },
		_meta: { "opencode/child-session-updates": true }
	};
}
var AcpWorkerClient = class AcpWorkerClient {
	agentInfo;
	connection;
	process;
	cx;
	initializeResponseValue;
	constructor(connection, process) {
		this.connection = connection;
		this.process = process;
		this.cx = connection.agent;
	}
	static connect(options) {
		const handlers = options.handlers ?? {};
		const app = acp.client({ name: options.clientName ?? "pi-opencode-supervisor" }).onRequest(acp.methods.client.session.requestPermission, async (ctx) => {
			if (handlers.onPermission) return handlers.onPermission(ctx.params);
			return { outcome: { outcome: "cancelled" } };
		}).onRequest(acp.methods.client.elicitation.create, async (ctx) => {
			if (handlers.onElicitation) return handlers.onElicitation(ctx.params);
			return { action: "cancel" };
		}).onNotification(acp.methods.client.session.update, (ctx) => {
			handlers.onUpdate?.(ctx.params);
		});
		let process;
		let connection;
		if (options.target.kind === "agent") connection = app.connect(options.target.agent);
		else {
			process = AcpProcess.spawn({
				command: options.target.command,
				args: options.target.args,
				cwd: options.target.cwd,
				env: options.target.env
			});
			connection = app.connect(process.stream);
		}
		connection.closed.then(() => handlers.onClosed?.());
		return new AcpWorkerClient(connection, process);
	}
	get initializeResponse() {
		return this.initializeResponseValue;
	}
	get closed() {
		return this.connection.closed;
	}
	get processExit() {
		return this.process?.exit;
	}
	get processId() {
		return this.process?.pid;
	}
	get stderr() {
		return this.process?.stderr;
	}
	async initialize(options = {}) {
		const response = await this.requestWithTimeout(acp.methods.agent.initialize, {
			protocolVersion: acp.PROTOCOL_VERSION,
			clientInfo: {
				name: options.clientName ?? "pi-opencode-supervisor",
				version: options.clientVersion ?? "0.1.0"
			},
			clientCapabilities: options.capabilities ?? defaultClientCapabilities()
		}, options.timeoutMs ?? 1e4);
		if (response.protocolVersion !== 1) throw new Error(`unsupported ACP protocol version ${response.protocolVersion}; expected stable v1`);
		this.initializeResponseValue = response;
		return response;
	}
	async newSession(request, timeoutMs = 3e4) {
		return this.requestWithTimeout(acp.methods.agent.session.new, request, timeoutMs);
	}
	async prompt(sessionId, text) {
		return this.cx.request(acp.methods.agent.session.prompt, {
			sessionId,
			prompt: [{
				type: "text",
				text
			}]
		});
	}
	/** OpenCode's explicitly advertised interim steering extension. The default
	* supervisor path remains the serialized queue; this method exists so a
	* capability probe can validate the extension without guessing its shape. */
	async steerInGeneration(sessionId, text) {
		return this.cx.request("_session/steering", {
			sessionId,
			prompt: [{
				type: "text",
				text
			}]
		});
	}
	async cancel(sessionId) {
		await this.cx.notify(acp.methods.agent.session.cancel, { sessionId });
	}
	async setConfigOption(request, timeoutMs = 1e4) {
		return this.requestWithTimeout(acp.methods.agent.session.setConfigOption, request, timeoutMs);
	}
	async setMode(request, timeoutMs = 1e4) {
		return this.requestWithTimeout(acp.methods.agent.session.setMode, request, timeoutMs);
	}
	async resumeSession(request, timeoutMs = 3e4) {
		return this.requestWithTimeout(acp.methods.agent.session.resume, request, timeoutMs);
	}
	async loadSession(request, timeoutMs = 3e4) {
		return this.requestWithTimeout(acp.methods.agent.session.load, request, timeoutMs);
	}
	async closeSession(sessionId, timeoutMs = 1e4) {
		return this.requestWithTimeout(acp.methods.agent.session.close, { sessionId }, timeoutMs);
	}
	async listSessions(request = {}, timeoutMs = 1e4) {
		return this.requestWithTimeout(acp.methods.agent.session.list, request, timeoutMs);
	}
	async dispose() {
		this.connection.close();
		await this.process?.dispose();
	}
	async requestWithTimeout(method, params, timeoutMs) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(/* @__PURE__ */ new Error(`ACP request ${method} timed out after ${timeoutMs}ms`)), timeoutMs);
		try {
			return await this.cx.request(method, params, {
				cancellationSignal: controller.signal,
				stopWaitingOnCancel: true
			});
		} finally {
			clearTimeout(timer);
		}
	}
};
// src/infrastructure/acp/simulator.ts
function sleep(ms, signal) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", aborted);
			resolve();
		}, ms);
		const aborted = () => {
			clearTimeout(timer);
			reject(/* @__PURE__ */ new Error("cancelled"));
		};
		if (signal?.aborted) aborted();
		else signal?.addEventListener("abort", aborted, { once: true });
	});
}
const modes = {
	currentModeId: "pi-supervised",
	availableModes: [
		{
			id: "pi-supervised",
			name: "Pi Supervised"
		},
		{
			id: "build",
			name: "Build"
		},
		{
			id: "plan",
			name: "Plan"
		}
	]
};
const configOptions = [
	{
		id: "model",
		name: "Model",
		category: "model",
		type: "select",
		currentValue: "ollama-cloud/test-model",
		options: [
			{
				value: "ollama-cloud/test-model",
				name: "Ollama Cloud / Test Model"
			},
			{
				value: "ollama-cloud/shared-model",
				name: "Ollama Cloud / Shared Model"
			},
			{
				value: "opencode/test-free",
				name: "OpenCode / Test Free"
			},
			{
				value: "opencode-go/shared-model",
				name: "OpenCode Go / Shared Model"
			},
			{
				value: "opencode-go/test-model",
				name: "OpenCode Go / Test Model"
			}
		]
	},
	{
		id: "effort",
		name: "Effort",
		category: "thought_level",
		type: "select",
		currentValue: "default",
		options: [{
			value: "default",
			name: "Default"
		}, {
			value: "high",
			name: "High"
		}]
	},
	{
		id: "mode",
		name: "Session Mode",
		category: "mode",
		type: "select",
		currentValue: "pi-supervised",
		options: [
			{
				value: "pi-supervised",
				name: "Pi Supervised"
			},
			{
				value: "build",
				name: "Build"
			},
			{
				value: "plan",
				name: "Plan"
			}
		]
	}
];
function buildConfigOptions(scenario) {
	if (!scenario.models && !scenario.currentModel) return configOptions;
	const models = scenario.models ?? configOptions.flatMap((o) => o.id === "model" && o.type === "select" ? o.options.map((i) => "value" in i ? i.value : "") : []);
	const currentValue = scenario.currentModel ?? models[0] ?? "ollama-cloud/test-model";
	return configOptions.map((o) => o.id === "model" && o.type === "select" ? {
		...o,
		currentValue,
		options: models.map((value) => ({
			value,
			name: value
		}))
	} : o);
}
function createSimulatedAcpAgent(scenario = {}) {
	const sessionConfigOptions = buildConfigOptions(scenario);
	const state = {
		prompts: [],
		cancellations: [],
		permissionRequests: [],
		elicitationRequests: [],
		sessions: /* @__PURE__ */ new Map(),
		configValues: [],
		modeValues: [],
		concurrentPromptRejections: []
	};
	const pending = /* @__PURE__ */ new Map();
	const notify = async (client, sessionId, update) => {
		await client.notify(acp.methods.client.session.update, {
			sessionId,
			update
		});
	};
	return {
		app: acp.agent({ name: "simulated-opencode-acp" }).onRequest(acp.methods.agent.initialize, () => ({
			protocolVersion: 1,
			agentInfo: {
				name: "OpenCode",
				version: "2.4.6-simulated"
			},
			agentCapabilities: {
				loadSession: true,
				promptCapabilities: {
					image: false,
					audio: false,
					embeddedContext: true
				},
				sessionCapabilities: {
					resume: {},
					close: {},
					list: {},
					additionalDirectories: {}
				}
			},
			authMethods: [],
			_meta: { steering: { supported: true } }
		})).onRequest(acp.methods.agent.session.new, (ctx) => {
			const sessionId = `sim-opencode-session-${state.sessions.size + 1}`;
			state.sessions.set(sessionId, {
				cwd: ctx.params.cwd,
				closed: false,
				resumed: 0
			});
			return {
				sessionId,
				modes,
				configOptions: sessionConfigOptions
			};
		}).onRequest(acp.methods.agent.session.resume, (ctx) => {
			const session = state.sessions.get(ctx.params.sessionId);
			if (!session) throw new Error(`unknown session ${ctx.params.sessionId}`);
			session.resumed += 1;
			return {};
		}).onRequest(acp.methods.agent.session.close, (ctx) => {
			const session = state.sessions.get(ctx.params.sessionId);
			if (session) session.closed = true;
			for (const controller of pending.get(ctx.params.sessionId) ?? []) controller.abort();
			return {};
		}).onRequest(acp.methods.agent.session.setConfigOption, (ctx) => {
			state.configValues.push({
				sessionId: ctx.params.sessionId,
				configId: ctx.params.configId,
				value: ctx.params.value
			});
			return { configOptions: sessionConfigOptions };
		}).onRequest(acp.methods.agent.session.setMode, (ctx) => {
			state.modeValues.push({
				sessionId: ctx.params.sessionId,
				modeId: ctx.params.modeId
			});
			return {};
		}).onRequest(acp.methods.agent.session.list, () => ({ sessions: [...state.sessions.entries()].map(([sessionId, session]) => ({
			sessionId,
			cwd: session.cwd,
			title: "Simulated OpenCode session"
		})) })).onRequest(acp.methods.agent.session.prompt, async (ctx) => {
			const active = pending.get(ctx.params.sessionId);
			if ((scenario.rejectConcurrentPrompts ?? true) && active?.size) {
				state.concurrentPromptRejections.push(ctx.params.sessionId);
				throw new Error("session already has an active prompt");
			}
			const text = ctx.params.prompt.map((block) => block.type === "text" ? block.text : "").join("\n").trim();
			state.prompts.push({
				sessionId: ctx.params.sessionId,
				text
			});
			if (scenario.failMessage) throw new Error(scenario.failMessage);
			const controller = new AbortController();
			const controllers = pending.get(ctx.params.sessionId) ?? /* @__PURE__ */ new Set();
			controllers.add(controller);
			pending.set(ctx.params.sessionId, controllers);
			try {
				const chunks = scenario.chunks ?? ["simulated opencode response"];
				for (const chunk of chunks) {
					await sleep(scenario.promptDelayMs ?? 1, controller.signal);
					await notify(ctx.client, ctx.params.sessionId, {
						sessionUpdate: "agent_message_chunk",
						content: {
							type: "text",
							text: chunk
						}
					});
				}
				if (scenario.emitUsage) await notify(ctx.client, ctx.params.sessionId, {
					sessionUpdate: "usage_update",
					used: 12e3,
					size: 2e5,
					cost: {
						amount: .0123,
						currency: "USD"
					}
				});
				if (scenario.requestPermission) {
					const nested = scenario.nestedPermission === true;
					const cwd = state.sessions.get(ctx.params.sessionId)?.cwd ?? "";
					const request = {
						sessionId: ctx.params.sessionId,
						toolCall: {
							toolCallId: "sim-tool-1",
							title: nested ? "Nested Write simulated file" : "Write simulated file",
							kind: "edit",
							status: "pending",
							name: "write",
							rawInput: {
								file_path: `${cwd}/simulated.txt`,
								content: "simulated"
							},
							locations: [{ path: `${cwd}/simulated.txt` }],
							_meta: nested ? { opencode: { childSessionId: "sim-child-session" } } : void 0
						},
						options: [
							{
								optionId: "once",
								name: "Allow once",
								kind: "allow_once"
							},
							{
								optionId: "always",
								name: "Always allow",
								kind: "allow_always"
							},
							{
								optionId: "reject",
								name: "Reject",
								kind: "reject_once"
							}
						]
					};
					state.permissionRequests.push(request);
					await notify(ctx.client, ctx.params.sessionId, {
						toolCallId: request.toolCall.toolCallId,
						title: request.toolCall.title,
						kind: "edit",
						status: "pending",
						locations: request.toolCall.locations,
						_meta: nested ? { opencode: { childSessionId: "sim-child-session" } } : void 0,
						sessionUpdate: "tool_call"
					});
					const response = await ctx.client.request(acp.methods.client.session.requestPermission, request);
					const selected = response.outcome.outcome === "selected" ? response.outcome.optionId : "cancelled";
					await notify(ctx.client, ctx.params.sessionId, {
						sessionUpdate: "tool_call_update",
						toolCallId: request.toolCall.toolCallId,
						status: selected === "once" || selected === "always" ? "completed" : "failed"
					});
				}
				if (scenario.requestElicitation) {
					const request = {
						mode: "form",
						sessionId: ctx.params.sessionId,
						message: "Provide simulated input",
						schema: {
							type: "object",
							properties: { answer: {
								type: "string",
								title: "Answer"
							} }
						}
					};
					state.elicitationRequests.push(request);
					await ctx.client.request(acp.methods.client.elicitation.create, request);
				}
				if (scenario.neverFinish) await sleep(6e4, controller.signal);
				return { stopReason: controller.signal.aborted ? "cancelled" : "end_turn" };
			} catch (error) {
				if (controller.signal.aborted || error instanceof Error && error.message === "cancelled") return { stopReason: "cancelled" };
				throw error;
			} finally {
				controllers.delete(controller);
			}
		}).onNotification(acp.methods.agent.session.cancel, (ctx) => {
			state.cancellations.push(ctx.params.sessionId);
			for (const controller of pending.get(ctx.params.sessionId) ?? []) controller.abort();
		}),
		state
	};
}
// src/infrastructure/persistence/worker-store.ts
const eventEnvelopeSchema = z.looseObject({
	eventId: z.string().min(1),
	workerId: z.string().min(1),
	sequence: z.number().int().positive(),
	timestamp: z.string().min(1),
	type: z.string().min(1),
	data: z.unknown()
});
const snapshotEnvelopeSchema = z.looseObject({
	version: z.literal(1),
	generatedAt: z.string(),
	workers: z.array(z.unknown())
});
var WorkerStore = class {
	directory;
	eventsPath;
	snapshotPath;
	writerLockPath;
	maxEventsInMemoryPerWorker;
	maxAcpUpdateStringBytes;
	snapshotMinIntervalMs;
	snapshotEventThreshold;
	useWriterLock;
	workers = /* @__PURE__ */ new Map();
	events = /* @__PURE__ */ new Map();
	listeners = /* @__PURE__ */ new Set();
	queue = Promise.resolve();
	initialized = false;
	lastSnapshotError;
	lastSnapshotAt = 0;
	eventsSinceSnapshot = 0;
	lockHeld = false;
	constructor(options) {
		this.directory = path.resolve(options.directory);
		this.eventsPath = path.join(this.directory, "events.jsonl");
		this.snapshotPath = path.join(this.directory, "snapshot.json");
		this.writerLockPath = path.join(this.directory, "writer.lock");
		this.maxEventsInMemoryPerWorker = options.maxEventsInMemoryPerWorker ?? 500;
		this.maxAcpUpdateStringBytes = options.maxAcpUpdateStringBytes ?? 8192;
		this.snapshotMinIntervalMs = options.snapshotMinIntervalMs ?? 2e3;
		this.snapshotEventThreshold = options.snapshotEventThreshold ?? 50;
		this.useWriterLock = options.writerLock ?? true;
	}
	onEvent(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	get snapshotError() {
		return this.lastSnapshotError;
	}
	async init() {
		return this.enqueue(async () => {
			await mkdir(this.directory, {
				recursive: true,
				mode: 448
			});
			await chmod(this.directory, 448).catch(() => void 0);
			if (this.useWriterLock) await this.acquireWriterLock();
			await chmod(this.eventsPath, 384).catch(() => void 0);
			await chmod(this.snapshotPath, 384).catch(() => void 0);
			this.workers.clear();
			this.events.clear();
			this.lastSnapshotError = void 0;
			let snapshotWorkers = 0;
			try {
				const raw = await readFile(this.snapshotPath, "utf8");
				const parsed = snapshotEnvelopeSchema.safeParse(JSON.parse(raw));
				if (parsed.success) for (const value of parsed.data.workers) {
					if (!this.isWorkerRecord(value)) continue;
					const record = jsonClone(value);
					record.pendingRequests = Array.isArray(record.pendingRequests) ? record.pendingRequests : [];
					record.instructions = Array.isArray(record.instructions) ? record.instructions : [];
					record.artifacts = Array.isArray(record.artifacts) ? record.artifacts : [];
					record.launch.runtime ??= "opencode";
					record.verification ??= initialVerification(record.updatedAt ?? isoNow());
					this.workers.set(record.workerId, record);
					snapshotWorkers += 1;
				}
			} catch (error) {
				if (error.code !== "ENOENT") this.lastSnapshotError = errorInfo(error).message;
			}
			let eventsRead = 0;
			let invalidLines = 0;
			try {
				const raw = await readFile(this.eventsPath, "utf8");
				for (const line of raw.split(/\r?\n/)) {
					if (!line.trim()) continue;
					try {
						const parsed = eventEnvelopeSchema.safeParse(JSON.parse(line));
						if (!parsed.success) {
							invalidLines += 1;
							continue;
						}
						const event = parsed.data;
						eventsRead += 1;
						this.rememberEvent(event);
						this.applyEvent(event);
					} catch {
						invalidLines += 1;
					}
				}
			} catch (error) {
				if (error.code !== "ENOENT") throw error;
			}
			for (const [workerId, workerEvents] of this.events) {
				const worker = this.workers.get(workerId);
				if (!worker) continue;
				worker.eventSequence = workerEvents.reduce((max, event) => Math.max(max, event.sequence), worker.eventSequence);
			}
			this.initialized = true;
			await this.writeSnapshot().catch((error) => {
				this.lastSnapshotError = errorInfo(error).message;
			});
			return {
				directory: this.directory,
				eventsRead,
				invalidLines,
				workers: Math.max(snapshotWorkers, this.workers.size),
				writerLockPath: this.useWriterLock ? this.writerLockPath : void 0
			};
		});
	}
	async close() {
		return this.enqueue(async () => {
			await this.writeSnapshot().catch((error) => {
				this.lastSnapshotError = errorInfo(error).message;
			});
			await this.releaseWriterLock();
		});
	}
	async registerWorker(input) {
		return this.enqueue(async () => {
			const now = isoNow();
			const workerId = newId("wrk");
			const record = {
				workerId,
				taskId: input.taskId ?? newId("task"),
				parentTaskId: input.parentTaskId,
				piSessionId: input.piSessionId,
				title: input.title,
				prompt: input.prompt,
				workspace: jsonClone(input.workspace),
				status: "queued",
				createdAt: now,
				updatedAt: now,
				lastActivityAt: now,
				eventSequence: 0,
				pendingRequests: [],
				instructions: [],
				capabilities: unverifiedCapabilities(),
				launch: jsonClone(input.launch),
				artifacts: [],
				verification: initialVerification(now),
				metadata: input.metadata ? jsonClone(input.metadata) : void 0
			};
			await this.appendEventLocked(workerId, "worker_registered", { record });
			const stored = this.workers.get(workerId);
			if (!stored) throw new Error(`worker ${workerId} was not materialized`);
			return jsonClone(stored);
		});
	}
	getWorker(workerId) {
		const worker = this.workers.get(workerId);
		return worker ? jsonClone(worker) : void 0;
	}
	listWorkers(filter = {}) {
		const statuses = filter.status === void 0 ? void 0 : Array.isArray(filter.status) ? new Set(filter.status) : /* @__PURE__ */ new Set([filter.status]);
		return [...this.workers.values()].filter((worker) => {
			if (statuses && !statuses.has(worker.status)) return false;
			if (filter.activeOnly && !activeWorkerStatuses.has(worker.status)) return false;
			return true;
		}).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((worker) => jsonClone(worker));
	}
	getEvents(workerId, options = {}) {
		const since = options.sinceSequence ?? 0;
		const limit = options.limit ?? 100;
		return (this.events.get(workerId) ?? []).filter((event) => event.sequence > since).slice(-limit).map((event) => jsonClone(event));
	}
	async patchWorker(workerId, patch, data = {}) {
		return this.enqueue(async () => {
			this.requireWorker(workerId);
			await this.appendEventLocked(workerId, "worker_patch", {
				patch: jsonClone(patch),
				...data
			});
			return jsonClone(this.requireWorker(workerId));
		});
	}
	async setStatus(workerId, to, reason) {
		return this.enqueue(async () => {
			const worker = this.requireWorker(workerId);
			if (worker.status === to) return jsonClone(worker);
			await this.appendEventLocked(workerId, "worker_status_changed", {
				from: worker.status,
				to,
				reason
			});
			return this.requireWorker(workerId);
		});
	}
	async openRequest(workerId, request) {
		return this.enqueue(async () => {
			this.requireWorker(workerId);
			const now = isoNow();
			const pending = {
				...jsonClone(request),
				state: "open",
				requestRevision: 1,
				createdAt: now,
				updatedAt: now
			};
			await this.appendEventLocked(workerId, "acp_request_opened", { request: pending });
			return jsonClone(pending);
		});
	}
	/** Atomically moves one open request into `deciding` and journals the intent
	* before any RPC resolver is invoked. This method is the race boundary for
	* decisions coming from the Pi model and the TUI. */
	async beginRequestDecision(input) {
		return this.enqueue(async () => {
			const pending = this.requireWorker(input.workerId).pendingRequests.find((request) => request.requestId === input.requestId);
			if (!pending || pending.state !== "open") throw new Error(`request ${input.requestId} is already resolved or stale`);
			if (pending.runtimeId !== input.runtimeId) throw new Error(`request ${input.requestId} belongs to a previous runtime generation`);
			if (input.acpSessionId !== void 0 && pending.acpSessionId && pending.acpSessionId !== input.acpSessionId) throw new Error(`request ${input.requestId} belongs to a different ACP session`);
			if (pending.authorityRevision !== input.authorityRevision) throw new Error(`request ${input.requestId} was opened under a different authority revision`);
			await this.appendEventLocked(input.workerId, "approval_decision_intent", {
				requestId: input.requestId,
				runtimeId: input.runtimeId,
				acpSessionId: input.acpSessionId,
				authorityRevision: input.authorityRevision,
				decision: jsonClone(input.decision),
				source: input.source
			});
			const updated = this.requireWorker(input.workerId).pendingRequests.find((request) => request.requestId === input.requestId);
			if (!updated) throw new Error(`request ${input.requestId} disappeared while deciding`);
			return jsonClone(updated);
		});
	}
	async recordDecisionDispatch(input) {
		await this.recordEvent(input.workerId, "approval_decision_dispatch", {
			requestId: input.requestId,
			ok: input.ok,
			transport: input.transport,
			error: input.error ? errorInfo(input.error) : void 0
		});
	}
	async closeRequest(workerId, requestId, state, response, invalidationReason) {
		return this.enqueue(async () => {
			this.requireWorker(workerId);
			await this.appendEventLocked(workerId, "acp_request_closed", {
				requestId,
				state,
				response,
				invalidationReason
			});
		});
	}
	async recordEvent(workerId, type, data) {
		return this.enqueue(async () => {
			this.requireWorker(workerId);
			await this.appendEventLocked(workerId, type, data);
		});
	}
	async appendAcpUpdate(workerId, notification) {
		return this.enqueue(async () => {
			this.requireWorker(workerId);
			const before = JSON.stringify(notification);
			const capped = capJsonValue(notification, this.maxAcpUpdateStringBytes);
			const truncated = before.length > JSON.stringify(capped).length;
			await this.appendEventLocked(workerId, "acp_update", {
				notification: capped,
				update: capped.update,
				truncated
			});
		});
	}
	async markDisconnected(workerId, reason) {
		return this.enqueue(async () => {
			this.requireWorker(workerId);
			await this.appendEventLocked(workerId, "worker_disconnected", { reason });
			return jsonClone(this.requireWorker(workerId));
		});
	}
	async invalidateInstruction(workerId, instructionId, reason) {
		await this.recordEvent(workerId, "instruction_invalidated", {
			instructionId,
			reason
		});
	}
	async updateVerification(workerId, verification) {
		const type = verification.state === "pending" ? "verification_started" : "verification_completed";
		await this.recordEvent(workerId, type, { verification });
	}
	async appendEventLocked(workerId, type, data) {
		const nextSequence = (this.workers.get(workerId)?.eventSequence ?? 0) + 1;
		const event = {
			eventId: newId("evt"),
			workerId,
			sequence: nextSequence,
			timestamp: isoNow(),
			type,
			data: jsonClone(data)
		};
		await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, {
			encoding: "utf8",
			mode: 384
		});
		this.rememberEvent(event);
		this.applyEvent(event);
		for (const listener of this.listeners) listener(jsonClone(event));
		this.eventsSinceSnapshot += 1;
		await this.maybeWriteSnapshot().catch((error) => {
			this.lastSnapshotError = errorInfo(error).message;
		});
		return jsonClone(event);
	}
	rememberEvent(event) {
		const list = this.events.get(event.workerId) ?? [];
		list.push(event);
		if (list.length > this.maxEventsInMemoryPerWorker) list.splice(0, list.length - this.maxEventsInMemoryPerWorker);
		list.sort((a, b) => a.sequence - b.sequence);
		this.events.set(event.workerId, list);
	}
	applyEvent(event) {
		const now = event.timestamp;
		if (event.type === "worker_registered") {
			const record = event.data.record;
			if (record && this.isWorkerRecord(record)) {
				const materialized = jsonClone(record);
				materialized.eventSequence = Math.max(materialized.eventSequence, event.sequence);
				materialized.updatedAt = event.timestamp;
				materialized.launch.runtime ??= "opencode";
				materialized.verification ??= initialVerification(event.timestamp);
				materialized.instructions ??= [];
				this.workers.set(event.workerId, materialized);
			}
			return;
		}
		const worker = this.workers.get(event.workerId);
		if (!worker) return;
		worker.eventSequence = Math.max(worker.eventSequence, event.sequence);
		worker.updatedAt = now;
		switch (event.type) {
			case "worker_status_changed": {
				const data = event.data;
				if (data.to) worker.status = data.to;
				worker.lastActivityAt = now;
				break;
			}
			case "worker_patch": {
				const patch = event.data.patch;
				if (patch) Object.assign(worker, jsonClone(patch));
				break;
			}
			case "worker_queued":
			case "worker_started":
			case "worker_idle":
			case "worker_reopened":
			case "acp_initialized":
			case "worker_cancel_sent":
			case "worker_runtime_closed":
			case "acp_config_applied":
				worker.lastActivityAt = now;
				break;
			case "acp_config_update": {
				const data = event.data;
				worker.effectiveConfig = {
					...worker.effectiveConfig ?? { updatedAt: now },
					configOptions: data.configOptions,
					updatedAt: now
				};
				worker.capabilities.configUpdates = "supported";
				worker.lastActivityAt = now;
				break;
			}
			case "acp_session_started": {
				const data = event.data;
				if (data.acpSessionId) worker.acpSessionId = data.acpSessionId;
				worker.status = "running";
				worker.effectiveConfig = {
					...worker.effectiveConfig ?? { updatedAt: now },
					configOptions: data.configOptions,
					updatedAt: now
				};
				worker.lastActivityAt = now;
				break;
			}
			case "acp_update": {
				worker.lastActivityAt = now;
				const update = event.data.update;
				if (update?.locations) for (const location of update.locations) {
					if (!location.path) continue;
					if (!worker.artifacts.some((artifact) => artifact.path === location.path)) worker.artifacts.push({
						type: "file",
						path: location.path,
						label: update.title
					});
				}
				if (update?.sessionUpdate === "usage_update") {
					worker.usage = {
						contextTokens: update.used,
						contextWindow: update.size,
						costAmount: update.cost?.amount,
						costCurrency: update.cost?.currency,
						scope: "unknown",
						updatedAt: now
					};
					worker.capabilities.usageReporting = "supported";
				}
				if (update?.sessionUpdate === "config_option_update") {
					worker.effectiveConfig = {
						...worker.effectiveConfig ?? { updatedAt: now },
						configOptions: update.configOptions,
						updatedAt: now
					};
					worker.capabilities.configUpdates = "supported";
				}
				if (hasOpenCodeChildMeta(update?._meta)) worker.capabilities.nestedSubagents = "supported";
				break;
			}
			case "acp_prompt_finished":
				worker.lastActivityAt = now;
				break;
			case "acp_request_opened": {
				const request = event.data.request;
				if (request) {
					worker.pendingRequests = worker.pendingRequests.filter((pending) => pending.requestId !== request.requestId);
					worker.pendingRequests.push(jsonClone(request));
					worker.status = request.kind === "permission" ? "waiting_permission" : "waiting_input";
					worker.capabilities[request.kind === "permission" ? "permissionRequests" : "questions"] = "supported";
				}
				worker.lastActivityAt = now;
				break;
			}
			case "approval_decision_intent": {
				const data = event.data;
				const pending = worker.pendingRequests.find((request) => request.requestId === data.requestId);
				if (pending && pending.state === "open") {
					pending.state = "deciding";
					pending.updatedAt = now;
				}
				worker.lastActivityAt = now;
				break;
			}
			case "approval_decision_dispatch":
				worker.lastActivityAt = now;
				break;
			case "acp_request_closed": {
				const data = event.data;
				const pending = worker.pendingRequests.find((request) => request.requestId === data.requestId);
				if (pending && data.state) {
					pending.state = data.state;
					pending.updatedAt = now;
					pending.response = data.response;
					pending.invalidationReason = data.invalidationReason;
				}
				if (!worker.pendingRequests.some((request) => request.state === "open" || request.state === "deciding") && (worker.status === "waiting_permission" || worker.status === "waiting_input")) worker.status = "running";
				worker.lastActivityAt = now;
				break;
			}
			case "instruction_queued": {
				const instruction = event.data.instruction;
				if (instruction) {
					worker.instructions = worker.instructions.filter((item) => item.instructionId !== instruction.instructionId);
					worker.instructions.push(jsonClone(instruction));
					if (worker.status === "idle") worker.status = "running";
				}
				worker.lastActivityAt = now;
				break;
			}
			case "instruction_dispatched":
			case "instruction_completed":
			case "instruction_failed":
			case "instruction_cancelled":
			case "instruction_invalidated":
				this.applyInstructionEvent(worker, event);
				worker.lastActivityAt = now;
				break;
			case "worker_completed": {
				const data = event.data;
				worker.status = "completed";
				worker.result = data.result;
				worker.error = void 0;
				worker.lastActivityAt = now;
				break;
			}
			case "worker_failed": {
				const data = event.data;
				worker.status = "failed";
				worker.error = data.error;
				worker.lastActivityAt = now;
				break;
			}
			case "worker_cancelled":
				worker.status = "cancelled";
				worker.lastActivityAt = now;
				break;
			case "worker_disconnected": {
				const data = event.data;
				if (activeWorkerStatuses.has(worker.status)) worker.status = "disconnected";
				worker.error = {
					message: data.reason ?? "worker disconnected",
					at: now
				};
				for (const pending of worker.pendingRequests) if (pending.state === "open" || pending.state === "deciding") {
					pending.state = "invalidated";
					pending.updatedAt = now;
					pending.invalidationReason = data.reason ?? "worker disconnected";
				}
				for (const instruction of worker.instructions) if (instruction.status === "queued" || instruction.status === "dispatching") {
					instruction.status = "invalidated";
					instruction.updatedAt = now;
					instruction.invalidationReason = data.reason ?? "worker disconnected";
				}
				worker.lastActivityAt = now;
				break;
			}
			case "worker_reconciled":
				worker.lastActivityAt = now;
				break;
			case "verification_started":
			case "verification_completed": {
				const verification = event.data.verification;
				if (verification) worker.verification = {
					...jsonClone(verification),
					updatedAt: now
				};
				worker.lastActivityAt = now;
				break;
			}
		}
	}
	applyInstructionEvent(worker, event) {
		const data = event.data;
		if (!data.instructionId) return;
		const instruction = worker.instructions.find((item) => item.instructionId === data.instructionId);
		if (!instruction) return;
		const now = event.timestamp;
		instruction.updatedAt = now;
		if (data.runtimeId) instruction.runtimeId = data.runtimeId;
		if (data.acpSessionId) instruction.acpSessionId = data.acpSessionId;
		const status = event.type === "instruction_dispatched" ? "dispatching" : event.type === "instruction_completed" ? "completed" : event.type === "instruction_failed" ? "failed" : event.type === "instruction_cancelled" ? "cancelled" : "invalidated";
		instruction.status = status;
		if (event.type === "instruction_dispatched") instruction.dispatchedAt = now;
		if (status === "completed" || status === "failed" || status === "cancelled") instruction.completedAt = now;
		if (data.stopReason) instruction.stopReason = data.stopReason;
		if (data.resultText !== void 0) instruction.resultText = data.resultText;
		if (data.error) instruction.error = data.error;
		if (data.reason) instruction.invalidationReason = data.reason;
		if (event.type === "instruction_completed") worker.result = {
			instructionId: instruction.instructionId,
			stopReason: data.stopReason,
			text: data.resultText,
			completedAt: now,
			partial: true
		};
	}
	requireWorker(workerId) {
		const worker = this.workers.get(workerId);
		if (!worker) throw new Error(`unknown worker: ${workerId}`);
		return worker;
	}
	isWorkerRecord(value) {
		if (typeof value !== "object" || value === null) return false;
		const record = value;
		return typeof record.workerId === "string" && typeof record.taskId === "string" && typeof record.prompt === "string" && typeof record.status === "string" && typeof record.launch === "object";
	}
	async maybeWriteSnapshot(force = false) {
		if (!this.initialized) return;
		if (!(force || this.eventsSinceSnapshot >= this.snapshotEventThreshold || Date.now() - this.lastSnapshotAt >= this.snapshotMinIntervalMs)) return;
		await this.writeSnapshot();
	}
	async writeSnapshot() {
		if (!this.initialized) return;
		const snapshot = {
			version: 1,
			generatedAt: isoNow(),
			workers: [...this.workers.values()].map((worker) => jsonClone(worker))
		};
		const temporary = `${this.snapshotPath}.tmp`;
		await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, {
			encoding: "utf8",
			mode: 384
		});
		await rename(temporary, this.snapshotPath);
		await chmod(this.snapshotPath, 384).catch(() => void 0);
		this.lastSnapshotAt = Date.now();
		this.eventsSinceSnapshot = 0;
	}
	async acquireWriterLock() {
		if (this.lockHeld) return;
		const payload = `${JSON.stringify({
			pid: process.pid,
			createdAt: isoNow()
		})}\n`;
		try {
			const handle = await open(this.writerLockPath, "wx", 384);
			await handle.writeFile(payload, "utf8");
			await handle.close();
			this.lockHeld = true;
			return;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
		const existing = await readFile(this.writerLockPath, "utf8").catch(() => "");
		let lockPid;
		try {
			lockPid = JSON.parse(existing || "{}").pid;
		} catch {
			lockPid = void 0;
		}
		const pid = Number(lockPid);
		if (Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) throw new Error(`another Pi supervisor process (pid ${pid}) owns the worker store at ${this.directory}`);
		await rm(this.writerLockPath, { force: true });
		const handle = await open(this.writerLockPath, "wx", 384);
		await handle.writeFile(payload, "utf8");
		await handle.close();
		this.lockHeld = true;
	}
	async releaseWriterLock() {
		if (!this.lockHeld) return;
		this.lockHeld = false;
		await rm(this.writerLockPath, { force: true }).catch(() => void 0);
	}
	enqueue(operation) {
		const run = this.queue.then(operation, operation);
		this.queue = run.then(() => void 0, () => void 0);
		return run;
	}
};
function isProcessAlive(pid) {
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
function hasOpenCodeChildMeta(meta) {
	if (!meta) return false;
	if (meta["opencode/child-session-updates"] === true) return true;
	const opencode = meta.opencode;
	return Boolean(opencode && typeof opencode === "object" && (opencode.childSessionId || opencode.child));
}
// src/infrastructure/workspace/git-worktree.ts
const execFileAsync$1 = promisify(execFile);
async function git(cwd, args) {
	return (await execFileAsync$1("git", [
		"-C",
		cwd,
		...args
	], { encoding: "utf8" })).stdout.trim();
}
var GitWorktreeManager = class {
	worktreeRoot;
	branchPrefix;
	constructor(options = {}) {
		this.worktreeRoot = options.worktreeRoot;
		this.branchPrefix = options.branchPrefix ?? "pi-opencode";
	}
	async prepare(input) {
		const repoRoot = path.resolve(input.repoRoot);
		const topLevel = await git(repoRoot, ["rev-parse", "--show-toplevel"]).catch((error) => {
			throw new Error(`not a git worktree: ${repoRoot}`, { cause: error });
		});
		const baseRef = input.baseRef ?? "HEAD";
		const baseCommit = await git(topLevel, [
			"rev-parse",
			"--verify",
			`${baseRef}^{commit}`
		]).catch((error) => {
			throw new Error(`git base ref ${baseRef} does not resolve to a commit in ${topLevel}`, { cause: error });
		});
		const root = this.worktreeRoot ?? path.join(os.homedir(), ".pi-opencode-supervisor", "worktrees", createHash("sha256").update(topLevel).digest("hex").slice(0, 16));
		const safeWorkerId = input.workerId.replace(/[^A-Za-z0-9_.-]/g, "-");
		const worktreePath = path.join(root, safeWorkerId);
		const branch = `${this.branchPrefix}/${safeWorkerId}`;
		await mkdir(root, { recursive: true });
		if (await stat(worktreePath).then(() => true, () => false)) throw new Error(`worktree path already exists; refusing to remove or reuse it: ${worktreePath}`);
		if (await git(topLevel, [
			"show-ref",
			"--verify",
			`refs/heads/${branch}`
		]).then(() => true, () => false)) throw new Error(`git branch already exists; refusing to reuse it: ${branch}`);
		await git(topLevel, [
			"worktree",
			"add",
			"-b",
			branch,
			worktreePath,
			baseCommit
		]);
		return {
			type: "git-worktree",
			path: worktreePath,
			repoRoot: topLevel,
			branch,
			baseRef,
			baseCommit
		};
	}
};
// src/infrastructure/runtimes/opencode-runtime.ts
const execFileAsync = promisify(execFile);
const localRequire = createRequire(import.meta.url);
const OPENCODE_EXPECTED_VERSION = "2.4.6";
const defaultOpenCodeEnvPassthrough = [
	"OPENAI_API_KEY",
	"OPENAI_BASE_URL",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_BASE_URL",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_GENERATIVE_AI_API_KEY",
	"XAI_API_KEY",
	"GROQ_API_KEY",
	"MISTRAL_API_KEY",
	"OPENROUTER_API_KEY",
	"TOGETHER_API_KEY",
	"FIREWORKS_API_KEY",
	"DEEPSEEK_API_KEY",
	"AZURE_OPENAI_API_KEY",
	"AZURE_OPENAI_ENDPOINT",
	"AWS_REGION",
	"AWS_DEFAULT_REGION",
	"AWS_PROFILE",
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
	"AWS_SESSION_TOKEN",
	"OLLAMA_HOST",
	"HTTPS_PROXY",
	"HTTP_PROXY",
	"NO_PROXY"
];
const baseEnvKeys = [
	"PATH",
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"TMPDIR",
	"TMP",
	"TEMP",
	"TERM",
	"COLORTERM",
	"LANG",
	"SSH_AUTH_SOCK",
	"GIT_SSH_COMMAND",
	"SYSTEMROOT",
	"COMSPEC",
	"PATHEXT",
	"WINDIR"
];
const launchOptionsSchema = z.strictObject({
	runtime: z.literal("opencode").optional(),
	command: z.string().min(1).optional(),
	args: z.array(z.string()).optional(),
	agent: z.string().min(1).optional(),
	mode: z.string().min(1).optional(),
	model: z.string().min(1).optional(),
	effort: z.string().min(1).optional(),
	envPassthrough: z.array(z.string().min(1)).optional(),
	env: z.record(z.string(), z.union([z.string(), z.undefined()])).optional(),
	opencodeConfig: z.record(z.string(), z.unknown()).optional(),
	additionalDirectories: z.array(z.string().min(1)).optional(),
	clientServices: z.literal("minimal").optional(),
	nestedDelegation: z.enum(["disabled", "enabled"]).optional(),
	providerPolicy: z.enum([
		"opencode-go-only",
		"zen-api-only",
		"both"
	]).optional()
});
function unique(values) {
	return [...new Set(values)];
}
function assertNonSecretOpenCodeConfig(config) {
	if (!config) return;
	const forbidden = /api[-_]?key|secret|token|password|credential|authorization/i;
	const visit = (value, pathParts) => {
		if (!value || typeof value !== "object") return void 0;
		if (Array.isArray(value)) {
			for (const [index, child] of value.entries()) {
				const nested = visit(child, [...pathParts, String(index)]);
				if (nested) return nested;
			}
			return;
		}
		for (const [key, child] of Object.entries(value)) {
			const keyPath = [...pathParts, key].join(".");
			if (forbidden.test(key)) return keyPath;
			const nested = visit(child, [...pathParts, key]);
			if (nested) return nested;
		}
	};
	const key = visit(config, []);
	if (key) throw new Error(`OpenCode config key ${key} looks secret-bearing; provide credentials through the approved environment or OpenCode auth instead`);
}
function defaultSupervisedOpenCodeConfig(nestedDelegation) {
	return {
		$schema: "https://opencode.ai/config.json",
		update: "disable",
		default_agent: "pi-supervised",
		agents: { "pi-supervised": {
			mode: "primary",
			description: "Implementation worker supervised by Pi",
			system: "You are an implementation worker supervised by Pi. Stay inside the assigned workspace and task scope. Ask for permission before edits, shell commands, external directories, or network access. Do not create nested subagents. Report concrete changes and verification evidence when finished.",
			permissions: [
				{
					action: "read",
					resource: "*",
					effect: "allow"
				},
				{
					action: "edit",
					resource: "*",
					effect: "ask"
				},
				{
					action: "shell",
					resource: "*",
					effect: "ask"
				},
				{
					action: "external_directory",
					resource: "*",
					effect: "ask"
				},
				{
					action: "webfetch",
					resource: "*",
					effect: "ask"
				},
				{
					action: "websearch",
					resource: "*",
					effect: "ask"
				},
				{
					action: "subagent",
					resource: "*",
					effect: nestedDelegation === "enabled" ? "ask" : "deny"
				}
			]
		} }
	};
}
function deepMergeConfig(base, overlay) {
	if (!overlay) return jsonClone(base);
	const merge = (left, right) => {
		if (Array.isArray(left) && Array.isArray(right)) return jsonClone(right);
		if (left && right && typeof left === "object" && typeof right === "object" && !Array.isArray(left) && !Array.isArray(right)) {
			const out = { ...left };
			for (const [key, value] of Object.entries(right)) out[key] = merge(out[key], value);
			return out;
		}
		return jsonClone(right);
	};
	return merge(base, overlay);
}
function stableJson(value) {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
	return JSON.stringify(value);
}
function copyEnvironment(explicitEnv, extraPassthrough = []) {
	const env = {};
	for (const key of baseEnvKeys) if (process.env[key] !== void 0) env[key] = process.env[key];
	for (const [key, value] of Object.entries(process.env)) if ((key.startsWith("LC_") || key.startsWith("XDG_")) && value !== void 0) env[key] = value;
	delete env.OPENCODE_CONFIG_DIR;
	delete env.OPENCODE_TEST_HOME;
	const passthrough = unique([...defaultOpenCodeEnvPassthrough, ...extraPassthrough]);
	for (const key of passthrough) if (process.env[key] !== void 0) env[key] = process.env[key];
	for (const [key, value] of Object.entries(explicitEnv)) env[key] = value;
	delete env.OPENCODE_CONFIG_DIR;
	delete env.OPENCODE_TEST_HOME;
	return {
		env,
		passthrough
	};
}
function credentialKinds(env) {
	const kinds = /* @__PURE__ */ new Set();
	if (defaultOpenCodeEnvPassthrough.filter((key) => key.endsWith("_API_KEY") || key.endsWith("_AUTH_TOKEN")).some((key) => env[key])) kinds.add("provider_env");
	const opencodeState = path.join(os.homedir(), ".local", "state", "opencode");
	const opencodeData = path.join(os.homedir(), ".local", "share", "opencode");
	if (existsSync(opencodeState) || existsSync(opencodeData)) kinds.add("opencode_account");
	if (kinds.size === 0) kinds.add("unknown");
	return [...kinds];
}
function platformPackageNames(platform, arch) {
	const osName = platform === "win32" ? "windows" : platform;
	const nodeArch = arch === "arm" ? "arm" : arch;
	const base = `@opencode/cli-${osName}-${nodeArch}`;
	if (platform === "linux" && nodeArch === "x64") return [
		base,
		`${base}-baseline`,
		`${base}-musl`,
		`${base}-baseline-musl`
	];
	if (platform === "linux") return [base, `${base}-musl`];
	if (nodeArch === "x64") return [base, `${base}-baseline`];
	return [base];
}
async function fileVersion(command) {
	try {
		const result = await execFileAsync(command, ["--version"], {
			encoding: "utf8",
			timeout: 5e3,
			maxBuffer: 131072
		});
		return `${result.stdout}\n${result.stderr}`.match(/opencode\s+v?(\d+\.\d+\.\d+)/i)?.[1];
	} catch {
		return;
	}
}
var OpenCodeRuntime = class {
	id = "opencode";
	displayName = "OpenCode";
	envPassthrough = defaultOpenCodeEnvPassthrough;
	configOptionAliases = {
		model: ["model"],
		mode: ["mode", "agent"],
		effort: ["effort"]
	};
	expectedVersion;
	resolvePackageJson;
	platform;
	arch;
	constructor(options = {}) {
		this.expectedVersion = options.expectedVersion ?? "2.4.6";
		this.resolvePackageJson = options.resolvePackageJson ?? ((packageName) => localRequire.resolve(`${packageName}/package.json`));
		this.platform = options.platform ?? process.platform;
		this.arch = options.arch ?? process.arch;
	}
	normalizeOptions(input) {
		if (input === void 0 || input === null) return { runtime: "opencode" };
		const parsed = launchOptionsSchema.safeParse(input);
		if (!parsed.success) throw new Error(`invalid OpenCode worker launch options: ${parsed.error.issues[0]?.message}`);
		const options = parsed.data;
		assertNonSecretOpenCodeConfig(options.opencodeConfig);
		if (options.agent && options.mode && options.agent !== options.mode) throw new Error(`conflicting OpenCode agent values: agent=${options.agent}, mode=${options.mode}`);
		if (options.command && !path.isAbsolute(options.command)) throw new Error("OpenCode executable override must be an operator-approved absolute path");
		for (const directory of options.additionalDirectories ?? []) if (!path.isAbsolute(directory)) throw new Error(`additional OpenCode directory must be absolute: ${directory}`);
		return {
			...jsonClone(options),
			runtime: "opencode"
		};
	}
	async prepareLaunch(input) {
		const options = this.normalizeOptions(input.options);
		const explicitEnv = {
			...input.env,
			...options.env
		};
		const { env, passthrough } = copyEnvironment(explicitEnv, options.envPassthrough);
		const resolved = await this.resolveExecutable(options.command);
		const executableVersion = await fileVersion(resolved.command);
		if (executableVersion && executableVersion !== this.expectedVersion) throw new Error(`OpenCode executable is version ${executableVersion}, expected ${this.expectedVersion}`);
		const runtimeDir = path.join(input.storeDirectory, "opencode", input.worker.workerId);
		const configDir = path.join(runtimeDir, "config");
		await mkdir(configDir, {
			recursive: true,
			mode: 448
		});
		await chmod(configDir, 448).catch(() => void 0);
		const nestedDelegation = options.nestedDelegation ?? "disabled";
		const config = deepMergeConfig(defaultSupervisedOpenCodeConfig(nestedDelegation), options.opencodeConfig);
		const configPath = path.join(configDir, "opencode.json");
		await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, {
			encoding: "utf8",
			mode: 384
		});
		await chmod(configPath, 384).catch(() => void 0);
		env.OPENCODE_CONFIG_DIR = configDir;
		const agent = options.agent ?? options.mode ?? "pi-supervised";
		const configFingerprint = createHash("sha256").update(stableJson(config)).digest("hex");
		const args = ["acp", ...options.args ?? []];
		const metadata = {
			runtime: "opencode",
			command: resolved.command,
			args,
			commandResolution: resolved.resolution,
			agent,
			requestedModeAlias: options.mode,
			model: options.model,
			effort: options.effort,
			envPassthrough: passthrough,
			envKeys: Object.keys(explicitEnv).sort(),
			configKeys: Object.keys(options.opencodeConfig ?? {}).sort(),
			configDir,
			configPath,
			configFingerprint,
			executableVersion,
			expectedVersion: this.expectedVersion,
			wireProtocolVersion: 1,
			credentialKinds: credentialKinds(env),
			additionalDirectories: options.additionalDirectories,
			clientServices: "minimal",
			nestedDelegation,
			providerPolicy: options.providerPolicy ?? "opencode-go-only"
		};
		return {
			command: metadata.command,
			args: metadata.args,
			env,
			metadata,
			sessionMeta: { opencode: {
				supervisor: "pi-opencode-supervisor",
				workerId: input.worker.workerId
			} }
		};
	}
	inferCapabilities(init) {
		const session = init.agentCapabilities?.sessionCapabilities;
		const rootMeta = init._meta ?? {};
		const agentMeta = init.agentCapabilities?._meta ?? {};
		const steering = rootMeta.steering?.supported === true;
		return {
			resume: session?.resume ? "supported" : "unsupported",
			close: session?.close ? "supported" : "unsupported",
			load: init.agentCapabilities?.loadSession ? "supported" : "unsupported",
			list: session?.list ? "supported" : "unsupported",
			cancellation: "supported",
			steering: steering ? "supported" : "unverified",
			nestedSubagents: agentMeta["opencode/child-session-updates"] === true ? "supported" : "unverified",
			usageReporting: "unverified"
		};
	}
	async resolveExecutable(explicit) {
		if (explicit) return {
			command: explicit,
			resolution: "explicit"
		};
		let cliPackageJson;
		try {
			cliPackageJson = this.resolvePackageJson("@opencode/cli");
		} catch {
			cliPackageJson = void 0;
		}
		if (cliPackageJson) {
			const packageRoot = path.dirname(cliPackageJson);
			const packageInfo = JSON.parse(await readFile(cliPackageJson, "utf8"));
			if (packageInfo.version !== this.expectedVersion) throw new Error(`@opencode/cli is version ${packageInfo.version}, expected ${this.expectedVersion}`);
			const binRelative = packageInfo.bin?.opencode ?? "bin/opencode.exe";
			const launcher = path.resolve(packageRoot, binRelative);
			if (existsSync(launcher) && await fileVersion(launcher) === this.expectedVersion) return {
				command: launcher,
				resolution: "packaged",
				packageVersion: packageInfo.version
			};
			const packageRequire = createRequire(cliPackageJson);
			for (const packageName of platformPackageNames(this.platform, this.arch)) try {
				const nativePackageJson = packageRequire.resolve(`${packageName}/package.json`);
				const nativeInfo = JSON.parse(await readFile(nativePackageJson, "utf8"));
				if (nativeInfo.version !== this.expectedVersion) continue;
				const binaryName = this.platform === "win32" ? "opencode.exe" : "opencode";
				const binary = path.join(path.dirname(nativePackageJson), "bin", binaryName);
				if (existsSync(binary)) return {
					command: binary,
					resolution: "native-package",
					packageVersion: nativeInfo.version,
					packageName
				};
			} catch {}
		}
		throw new Error(`could not resolve a working OpenCode ${this.expectedVersion} executable from @opencode/cli; install the package with its native optional dependency or provide an absolute executable override`);
	}
};
// src/infrastructure/runtimes/index.ts
function createDefaultRuntimeRegistry() {
	return new RuntimeRegistry([new OpenCodeRuntime()], "opencode");
}
// src/infrastructure/langfuse/redaction.ts
function redactPayload(value) {
	return redactJsonValue(value);
}
// src/infrastructure/langfuse/types.ts
const defaultLangfuseExporterConfig = {
	enabled: false,
	host: "https://cloud.langfuse.com",
	publicKey: "",
	secretKey: "",
	exportPayloads: false,
	maxQueuedEvents: 500,
	flushIntervalMs: 5e3
};
// src/infrastructure/langfuse/exporter.ts
/** Small optional OTLP/HTTP exporter. Telemetry is deliberately outside the
* worker control path: failures only affect these local stats. */
var LangfuseExporter = class {
	enabled;
	config;
	queue = [];
	unsubscribe;
	timer;
	flushing = false;
	sent = 0;
	dropped = 0;
	failed = 0;
	lastError;
	lastFlushAt;
	constructor(options) {
		this.config = {
			...defaultLangfuseExporterConfig,
			...options.config
		};
		this.enabled = Boolean(this.config.enabled && this.config.host && this.config.publicKey && this.config.secretKey);
		this.unsubscribe = options.store.onEvent((event) => this.enqueue(event));
	}
	start() {
		if (!this.enabled || this.timer) return;
		this.timer = setInterval(() => void this.flush(), this.config.flushIntervalMs ?? 5e3);
		this.timer.unref?.();
	}
	enqueue(event) {
		if (!this.enabled) return;
		if (this.queue.length >= (this.config.maxQueuedEvents ?? 500)) {
			this.dropped += 1;
			return;
		}
		this.queue.push(event);
	}
	async flush() {
		if (!this.enabled || this.flushing || this.queue.length === 0) return;
		this.flushing = true;
		const batch = this.queue.splice(0, 100);
		try {
			const auth = Buffer.from(`${this.config.publicKey}:${this.config.secretKey}`).toString("base64");
			const response = await fetch(`${this.config.host.replace(/\/$/, "")}/api/public/otel/v1/traces`, {
				method: "POST",
				headers: {
					authorization: `Basic ${auth}`,
					"content-type": "application/json"
				},
				body: JSON.stringify({ resourceSpans: batch.map((event) => this.eventSpan(event)) }),
				signal: AbortSignal.timeout(1e4)
			});
			if (!response.ok) throw new Error(`Langfuse export failed with HTTP ${response.status}`);
			this.sent += batch.length;
			this.lastFlushAt = isoNow();
		} catch (error) {
			this.failed += batch.length;
			this.lastError = errorInfo(error).message;
		} finally {
			this.flushing = false;
		}
	}
	stats() {
		return {
			enabled: this.enabled,
			queued: this.queue.length,
			sent: this.sent,
			dropped: this.dropped,
			failed: this.failed,
			lastError: this.lastError,
			lastFlushAt: this.lastFlushAt
		};
	}
	async stop() {
		if (this.timer) clearInterval(this.timer);
		this.timer = void 0;
		await this.flush().catch(() => void 0);
		this.unsubscribe();
	}
	eventSpan(event) {
		const traceId = createHash("sha256").update(`worker:${event.workerId}`).digest("hex").slice(0, 32);
		const spanId = createHash("sha256").update(event.eventId).digest("hex").slice(0, 16);
		const timeUnixNano = `${Date.parse(event.timestamp)}000000`;
		const attributes = Object.entries({
			"worker.id": event.workerId,
			"worker.event.type": event.type,
			"worker.event.sequence": event.sequence,
			"worker.event.data": this.config.exportPayloads ? JSON.stringify(redactPayload(event.data)) : void 0
		}).filter(([, value]) => value !== void 0);
		return {
			resource: { attributes: [{
				key: "service.name",
				value: { stringValue: "pi-opencode-supervisor" }
			}] },
			scopeSpans: [{
				scope: { name: "pi-opencode-supervisor" },
				spans: [{
					traceId,
					spanId,
					name: event.type,
					startTimeUnixNano: timeUnixNano,
					endTimeUnixNano: timeUnixNano,
					attributes: attributes.map(([key, value]) => ({
						key,
						value: attributeValue(value)
					}))
				}]
			}]
		};
	}
};
function attributeValue(value) {
	if (typeof value === "number") return { intValue: Math.trunc(value) };
	return { stringValue: String(value) };
}
// src/application/worker-manager.ts
const projectDevelopmentAuthority = {
	profileName: "project-development",
	revision: 1,
	allowPersistentApprovals: false,
	allowedActions: [
		"read",
		"edit",
		"write",
		"patch",
		"shell",
		"execute",
		"external_directory",
		"webfetch",
		"websearch"
	],
	deniedActions: ["subagent", "task"],
	outsideAuthority: "operator"
};
var WorkerManager = class {
	store;
	worktreeManager;
	runtimeRegistry;
	clientFactory;
	maxConcurrentWorkers;
	maxQueuedInstructions;
	idleRetentionMs;
	authority;
	runtimes = /* @__PURE__ */ new Map();
	queuedWorkerIds = [];
	pendingResolvers = /* @__PURE__ */ new Map();
	launchOptions = /* @__PURE__ */ new Map();
	listeners = /* @__PURE__ */ new Set();
	startPromises = /* @__PURE__ */ new Map();
	shuttingDown = false;
	unsubscribeStore;
	constructor(options) {
		this.store = options.store;
		this.worktreeManager = options.worktreeManager ?? new GitWorktreeManager();
		this.runtimeRegistry = options.runtimeRegistry ?? createDefaultRuntimeRegistry();
		this.maxConcurrentWorkers = options.maxConcurrentWorkers ?? 2;
		this.maxQueuedInstructions = options.maxQueuedInstructions ?? 8;
		this.idleRetentionMs = options.idleRetentionMs ?? 12e4;
		this.authority = options.authority ?? projectDevelopmentAuthority;
		this.clientFactory = options.clientFactory ?? ((target, handlers) => AcpWorkerClient.connect({
			target,
			handlers
		}));
		this.unsubscribeStore = this.store.onEvent((event) => {
			for (const listener of this.listeners) listener(event);
		});
	}
	onEvent(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	async spawnWorker(input) {
		if (!input.prompt.trim()) throw new Error("worker prompt must not be empty");
		const launchOptions = this.runtimeRegistry.resolve(input.launch?.runtime).normalizeOptions(input.launch ?? {});
		const workspace = {
			type: input.workspacePolicy ?? "git-worktree",
			path: path.resolve(input.cwd ?? input.repoRoot ?? process.cwd()),
			repoRoot: input.repoRoot ? path.resolve(input.repoRoot) : void 0,
			baseRef: input.baseRef
		};
		const record = await this.store.registerWorker({
			prompt: input.prompt,
			title: input.title,
			taskId: input.taskId,
			parentTaskId: input.parentTaskId,
			piSessionId: input.piSessionId,
			workspace,
			launch: provisionalLaunchMetadata(launchOptions),
			metadata: input.metadata
		});
		this.launchOptions.set(record.workerId, launchOptions);
		this.queuedWorkerIds.push(record.workerId);
		await this.store.recordEvent(record.workerId, "worker_queued", { concurrencyLimit: this.maxConcurrentWorkers });
		this.pumpQueue();
		return record;
	}
	listWorkers(filter = {}) {
		return this.store.listWorkers(filter);
	}
	getWorker(workerId) {
		return this.store.getWorker(workerId);
	}
	inspectRequest(workerId, requestId) {
		return this.store.getWorker(workerId)?.pendingRequests.find((request) => request.requestId === requestId);
	}
	workerActivity(workerId, options = {}) {
		const allEvents = this.store.getEvents(workerId, options);
		const events = options.collapseNested === false ? allEvents : collapseNestedAcpEvents(allEvents);
		return {
			workerId,
			events,
			latestSequence: this.store.getWorker(workerId)?.eventSequence ?? 0,
			truncated: events.length === (options.limit ?? 100),
			collapsedNestedCount: allEvents.length - events.length
		};
	}
	async steerWorker(workerId, text, deliveryPolicy = "enqueue") {
		return this.enqueueInstruction(workerId, text, deliveryPolicy);
	}
	async enqueueInstruction(workerId, text, deliveryPolicy = "enqueue") {
		if (!text.trim()) throw new Error("instruction text must not be empty");
		const worker = this.requireWorker(workerId);
		const runtime = this.runtimes.get(workerId);
		if (!runtime?.client || !runtime.acpSessionId) throw new Error(`worker ${workerId} has no live OpenCode session`);
		if (!activeWorkerStatuses.has(worker.status) || worker.status === "queued" || worker.status === "starting") throw new Error(`worker ${workerId} cannot accept instructions while ${worker.status}`);
		const queued = worker.instructions.filter((instruction) => instruction.status === "queued");
		if (queued.length >= this.maxQueuedInstructions) throw new Error(`worker ${workerId} already has ${queued.length} queued instructions`);
		if (deliveryPolicy === "interrupt-and-follow-up" && !runtime.activeInstructionId) throw new Error("interrupt-and-follow-up requires an active prompt; use enqueue otherwise");
		const now = isoNow();
		const instruction = {
			instructionId: newId("ins"),
			workerId,
			runtimeId: runtime.runtimeId,
			acpSessionId: runtime.acpSessionId,
			text,
			deliveryPolicy,
			status: "queued",
			createdAt: now,
			updatedAt: now
		};
		if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
		runtime.idleTimer = void 0;
		await this.store.recordEvent(workerId, "instruction_queued", { instruction });
		if (deliveryPolicy === "interrupt-and-follow-up") {
			await runtime.client.cancel(runtime.acpSessionId);
			await this.store.recordEvent(workerId, "worker_cancel_sent", {
				reason: "interrupt-and-follow-up",
				instructionId: instruction.instructionId
			});
		}
		this.drainInstructions(runtime);
		return {
			instructionId: instruction.instructionId,
			workerId,
			delivery: deliveryPolicy === "enqueue" ? "queued" : "interrupt-requested",
			position: queued.length + 1,
			activeInstructionId: runtime.activeInstructionId,
			queueDepth: queued.length + 1,
			message: deliveryPolicy === "enqueue" ? "Instruction queued; OpenCode will receive it after the active prompt settles." : "Cancellation requested for the active prompt; the follow-up will run after cancellation settles."
		};
	}
	async cancelWorker(workerId) {
		this.requireWorker(workerId);
		const queueIndex = this.queuedWorkerIds.indexOf(workerId);
		if (queueIndex >= 0) {
			this.queuedWorkerIds.splice(queueIndex, 1);
			this.launchOptions.delete(workerId);
			await this.store.recordEvent(workerId, "worker_cancelled", { reason: "cancelled while queued" });
			return;
		}
		const runtime = this.runtimes.get(workerId);
		if (!runtime?.client || !runtime.acpSessionId) throw new Error(`worker ${workerId} has no live OpenCode session to cancel`);
		runtime.cancelRequested = true;
		if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
		runtime.idleTimer = void 0;
		const worker = this.requireWorker(workerId);
		for (const instruction of worker.instructions.filter((item) => item.status === "queued")) await this.store.recordEvent(workerId, "instruction_cancelled", {
			instructionId: instruction.instructionId,
			reason: "worker cancellation clears unsent queued instructions by default"
		});
		if (runtime.activeInstructionId) {
			await runtime.client.cancel(runtime.acpSessionId);
			await this.store.recordEvent(workerId, "worker_cancel_sent", {});
			await this.patchCapabilities(workerId, { cancellation: "supported" });
			return;
		}
		await this.store.recordEvent(workerId, "worker_cancelled", { reason: "cancelled while idle" });
		await this.cleanupRuntime(runtime, "cancelled");
	}
	async respondPermission(workerId, requestId, optionId, options = {}) {
		const pending = this.requireWorker(workerId).pendingRequests.find((request) => request.requestId === requestId && request.kind === "permission");
		if (!pending || pending.state !== "open") throw new Error(`permission request ${requestId} is not open for worker ${workerId}`);
		if (!pending.options?.some((option) => option.optionId === optionId)) throw new Error(`permission option ${optionId} was not offered for request ${requestId}`);
		const validation = validateDecisionAuthority(pending, pending.options.find((item) => item.optionId === optionId), this.authority, options);
		if (!validation.allowed) throw new Error(validation.reason ?? "permission decision is outside authority");
		const response = { outcome: {
			outcome: "selected",
			optionId
		} };
		await this.resolvePending(workerId, requestId, response, "answered", options.source ?? "model", {
			kind: "permission",
			optionId,
			persistent: validation.persistent
		});
	}
	async cancelPermission(workerId, requestId, options = {}) {
		await this.resolvePending(workerId, requestId, { outcome: { outcome: "cancelled" } }, "cancelled", options.source ?? "model", {
			kind: "permission",
			cancelled: true
		});
	}
	async respondElicitation(workerId, requestId, response, options = {}) {
		await this.resolvePending(workerId, requestId, response, "answered", options.source ?? "model", {
			kind: "elicitation",
			action: response.action
		});
	}
	/** Selects an OpenCode primary agent. This is intentionally not a generic
	* permission escalation mechanism. */
	async setSessionAgent(workerId, agent) {
		const runtime = this.runtimes.get(workerId);
		if (!runtime?.client || !runtime.acpSessionId) throw new Error(`worker ${workerId} has no live OpenCode session in this supervisor process`);
		await this.applySessionAgent(workerId, runtime.client, runtime.acpSessionId, runtime, agent);
		await this.patchEffectiveConfig(workerId, { agent });
	}
	async recordVerification(workerId, verification) {
		this.requireWorker(workerId);
		await this.store.updateVerification(workerId, verification);
	}
	async reconcile() {
		for (const worker of this.store.listWorkers({ activeOnly: true })) {
			const runtime = this.runtimes.get(worker.workerId);
			if (runtime?.client && !runtime.closing) continue;
			if (worker.status === "queued" && this.queuedWorkerIds.includes(worker.workerId)) continue;
			await this.invalidateOpenRequests(worker.workerId, "supervisor restarted or runtime lost");
			for (const instruction of worker.instructions.filter((item) => item.status === "queued" || item.status === "dispatching")) await this.store.invalidateInstruction(worker.workerId, instruction.instructionId, "supervisor restarted or runtime lost; uncertain work is not replayed");
			await this.store.markDisconnected(worker.workerId, "supervisor restarted or runtime lost; live execution state is unknown");
			await this.store.recordEvent(worker.workerId, "worker_reconciled", {});
		}
	}
	async waitForWorker(workerId, timeoutMs = 1e4) {
		const started = Date.now();
		while (Date.now() - started < timeoutMs) {
			const worker = this.requireWorker(workerId);
			if (terminalWorkerStatuses.has(worker.status) || worker.status === "disconnected") return worker;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`timed out waiting for worker ${workerId}`);
	}
	async waitForIdle(workerId, timeoutMs = 1e4) {
		const started = Date.now();
		while (Date.now() - started < timeoutMs) {
			const worker = this.requireWorker(workerId);
			if (worker.status === "idle" || terminalWorkerStatuses.has(worker.status) || worker.status === "disconnected") return worker;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`timed out waiting for worker ${workerId} to become idle`);
	}
	async shutdown() {
		this.shuttingDown = true;
		for (const runtime of this.runtimes.values()) {
			runtime.closing = true;
			if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
			await this.invalidateOpenRequests(runtime.workerId, "supervisor shutdown").catch(() => void 0);
			await runtime.client?.dispose();
		}
		await Promise.allSettled(this.startPromises.values());
		this.unsubscribeStore();
	}
	async pumpQueue() {
		if (this.shuttingDown) return;
		const activeCount = [...this.runtimes.values()].filter((runtime) => !runtime.closing).length;
		let slots = this.maxConcurrentWorkers - activeCount;
		while (slots > 0 && this.queuedWorkerIds.length > 0) {
			const workerId = this.queuedWorkerIds.shift();
			if (!workerId) break;
			slots -= 1;
			const startPromise = (async () => {
				try {
					await this.startWorker(workerId);
				} catch (error) {
					await this.failWorker(workerId, error);
					const runtime = this.runtimes.get(workerId);
					if (runtime) await this.cleanupRuntime(runtime, "startup failed");
				} finally {
					this.startPromises.delete(workerId);
				}
			})();
			this.startPromises.set(workerId, startPromise);
		}
	}
	async startWorker(workerId) {
		let worker = this.requireWorker(workerId);
		const runtime = {
			workerId,
			runtimeId: newId("run"),
			cancelRequested: false,
			closing: false,
			outputText: "",
			draining: false
		};
		this.runtimes.set(workerId, runtime);
		await this.store.patchWorker(workerId, { runtimeId: runtime.runtimeId });
		await this.store.setStatus(workerId, "starting", "worker selected from queue");
		await this.store.recordEvent(workerId, "worker_started", { runtimeId: runtime.runtimeId });
		const workspace = await this.prepareWorkspace(worker);
		await this.store.patchWorker(workerId, { workspace });
		worker = this.requireWorker(workerId);
		const runtimePort = this.runtimeRegistry.resolve(worker.launch.runtime);
		const options = this.launchOptions.get(workerId) ?? { runtime: "opencode" };
		const prepared = await runtimePort.prepareLaunch({
			worker,
			storeDirectory: this.store.directory,
			workspacePath: workspace.path,
			options,
			env: options.env ?? {}
		});
		await this.store.patchWorker(workerId, { launch: prepared.metadata });
		const target = {
			kind: "process",
			command: prepared.command,
			args: prepared.args,
			cwd: workspace.path,
			env: prepared.env
		};
		const client = this.clientFactory(target, {
			onUpdate: (notification) => void this.handleUpdate(runtime, notification),
			onPermission: (request) => this.handlePermission(runtime, request),
			onElicitation: (request) => this.handleElicitation(runtime, request),
			onClosed: () => void this.handleConnectionClosed(runtime)
		});
		runtime.client = client;
		const initialize = await client.initialize();
		await this.store.recordEvent(workerId, "acp_initialized", { response: initialize });
		await this.patchCapabilities(workerId, runtimePort.inferCapabilities?.(initialize) ?? {});
		const session = await client.newSession({
			cwd: workspace.path,
			mcpServers: [],
			additionalDirectories: prepared.metadata.additionalDirectories,
			_meta: prepared.sessionMeta
		});
		runtime.acpSessionId = session.sessionId;
		runtime.configOptions = session.configOptions ?? void 0;
		runtime.modes = session.modes ?? void 0;
		await this.store.recordEvent(workerId, "acp_session_started", {
			acpSessionId: session.sessionId,
			modes: session.modes,
			configOptions: session.configOptions,
			response: session
		});
		const providerPolicy = parseProviderPolicy(prepared.metadata.providerPolicy);
		await this.patchEffectiveConfig(workerId, { providerPolicy });
		if (prepared.metadata.model) {
			if (!modelSatisfiesProviderPolicy(prepared.metadata.model, providerPolicy)) throw new Error(`requested model ${prepared.metadata.model} violates provider policy ${providerPolicy}; change the Pi setting opencodeSupervisor.providerPolicy to allow this provider bucket`);
			await this.applySessionConfigOption(workerId, client, session.sessionId, runtime, "model", prepared.metadata.model);
			await this.patchEffectiveConfig(workerId, { model: prepared.metadata.model });
		} else if (providerPolicy !== "both") {
			const modelOption = findConfigOption(runtime.configOptions, "model", ["model"]);
			const advertised = modelOption?.type === "select" ? flattenConfigValues(modelOption.options) : [];
			const currentValue = modelOption && "currentValue" in modelOption ? modelOption.currentValue : void 0;
			const currentModel = typeof currentValue === "string" ? currentValue : void 0;
			if (!modelSatisfiesProviderPolicy(currentModel, providerPolicy)) {
				const fallback = selectPolicyCompliantModel(currentModel, advertised, providerPolicy);
				if (!fallback) throw new Error(`session default model ${currentModel ?? "(none)"} violates provider policy ${providerPolicy} and OpenCode advertises no compliant model`);
				await this.applySessionConfigOption(workerId, client, session.sessionId, runtime, "model", fallback);
				await this.patchEffectiveConfig(workerId, {
					model: fallback,
					providerPolicy
				});
			} else if (currentModel) await this.patchEffectiveConfig(workerId, {
				model: currentModel,
				providerPolicy
			});
		}
		if (prepared.metadata.effort) {
			await this.applySessionConfigOption(workerId, client, session.sessionId, runtime, "effort", prepared.metadata.effort);
			await this.patchEffectiveConfig(workerId, { effort: prepared.metadata.effort });
		}
		if (prepared.metadata.agent) {
			await this.applySessionAgent(workerId, client, session.sessionId, runtime, prepared.metadata.agent);
			await this.patchEffectiveConfig(workerId, { agent: prepared.metadata.agent });
		}
		const instruction = {
			instructionId: newId("ins"),
			workerId,
			runtimeId: runtime.runtimeId,
			acpSessionId: session.sessionId,
			text: worker.prompt,
			deliveryPolicy: "enqueue",
			status: "queued",
			createdAt: isoNow(),
			updatedAt: isoNow()
		};
		await this.store.recordEvent(workerId, "instruction_queued", { instruction });
		this.drainInstructions(runtime);
	}
	async prepareWorkspace(worker) {
		if (worker.workspace.type !== "git-worktree") return worker.workspace;
		return this.worktreeManager.prepare({
			workerId: worker.workerId,
			repoRoot: worker.workspace.repoRoot ?? worker.workspace.path,
			baseRef: worker.workspace.baseRef
		});
	}
	async drainInstructions(runtime) {
		if (runtime.draining || runtime.closing) return;
		runtime.draining = true;
		try {
			for (;;) {
				const worker = this.store.getWorker(runtime.workerId);
				if (!worker || !runtime.client || !runtime.acpSessionId || runtime.closing) return;
				const next = worker.instructions.find((instruction) => instruction.status === "queued");
				if (!next) return;
				runtime.activeInstructionId = next.instructionId;
				runtime.outputText = "";
				await this.store.recordEvent(runtime.workerId, "instruction_dispatched", {
					instructionId: next.instructionId,
					runtimeId: runtime.runtimeId,
					acpSessionId: runtime.acpSessionId
				});
				try {
					const response = await runtime.client.prompt(runtime.acpSessionId, next.text);
					await this.store.recordEvent(runtime.workerId, "acp_prompt_finished", {
						instructionId: next.instructionId,
						response
					});
					if (response.stopReason === "cancelled") await this.store.recordEvent(runtime.workerId, "instruction_cancelled", {
						instructionId: next.instructionId,
						stopReason: response.stopReason,
						reason: runtime.cancelRequested ? "worker cancelled" : "prompt cancelled"
					});
					else if (response.stopReason === "end_turn") await this.store.recordEvent(runtime.workerId, "instruction_completed", {
						instructionId: next.instructionId,
						stopReason: response.stopReason,
						resultText: runtime.outputText
					});
					else await this.store.recordEvent(runtime.workerId, "instruction_failed", {
						instructionId: next.instructionId,
						stopReason: response.stopReason,
						error: {
							message: `OpenCode stopped with ${response.stopReason}`,
							code: response.stopReason
						}
					});
				} catch (error) {
					const info = errorInfo(error);
					if (runtime.closing || this.shuttingDown) await this.store.recordEvent(runtime.workerId, "instruction_invalidated", {
						instructionId: next.instructionId,
						reason: `runtime closed before completion was known: ${info.message}`
					});
					else await this.store.recordEvent(runtime.workerId, "instruction_failed", {
						instructionId: next.instructionId,
						error: info
					});
					if (!runtime.cancelRequested) throw error;
				} finally {
					runtime.activeInstructionId = void 0;
				}
				if (runtime.cancelRequested) {
					await this.finishCancelled(runtime);
					return;
				}
			}
		} catch (error) {
			if (!runtime.closing && !runtime.cancelRequested && !this.shuttingDown) {
				await this.failWorker(runtime.workerId, error);
				await this.cleanupRuntime(runtime, "instruction dispatch failed");
			}
		} finally {
			runtime.draining = false;
			if (!runtime.closing && !runtime.cancelRequested) {
				const worker = this.store.getWorker(runtime.workerId);
				if (worker?.instructions.some((instruction) => instruction.status === "queued") && runtime.client && runtime.acpSessionId) this.drainInstructions(runtime);
				else if (worker) this.scheduleIdle(runtime);
			}
		}
	}
	scheduleIdle(runtime) {
		if (runtime.closing || runtime.activeInstructionId || !this.runtimes.has(runtime.workerId)) return;
		(async () => {
			const worker = this.store.getWorker(runtime.workerId);
			if (!worker || worker.status === "idle" || terminalWorkerStatuses.has(worker.status)) return;
			if (worker.instructions.some((instruction) => instruction.status === "queued" || instruction.status === "dispatching")) return;
			const result = worker.result ? {
				...worker.result,
				partial: false
			} : void 0;
			await this.store.patchWorker(runtime.workerId, result ? { result } : {});
			await this.store.setStatus(runtime.workerId, "idle", "instruction queue settled; process retained briefly");
			await this.store.recordEvent(runtime.workerId, "worker_idle", { idleRetentionMs: this.idleRetentionMs });
			runtime.idleTimer = setTimeout(() => {
				this.finalizeIdleWorker(runtime.workerId);
			}, this.idleRetentionMs);
			runtime.idleTimer.unref?.();
		})();
	}
	async finalizeIdleWorker(workerId) {
		const runtime = this.runtimes.get(workerId);
		if (!runtime || runtime.activeInstructionId || runtime.closing) return;
		const worker = this.store.getWorker(workerId);
		if (!worker || worker.instructions.some((instruction) => instruction.status === "queued" || instruction.status === "dispatching")) return;
		await this.invalidateOpenRequests(workerId, "worker finalized after idle retention");
		await this.store.recordEvent(workerId, "worker_completed", { result: {
			...worker.result ?? { completedAt: isoNow() },
			partial: false
		} });
		await this.cleanupRuntime(runtime, "idle retention elapsed");
	}
	async finishCancelled(runtime) {
		const worker = this.store.getWorker(runtime.workerId);
		if (worker && worker.status !== "cancelled") await this.store.recordEvent(runtime.workerId, "worker_cancelled", { reason: "cancelled" });
		await this.cleanupRuntime(runtime, "cancelled");
	}
	async cleanupRuntime(runtime, reason) {
		if (runtime.closing) return;
		runtime.closing = true;
		if (runtime.idleTimer) clearTimeout(runtime.idleTimer);
		await this.invalidateOpenRequests(runtime.workerId, `worker runtime closed: ${reason}`).catch(() => void 0);
		if (runtime.client && runtime.acpSessionId) await runtime.client.closeSession(runtime.acpSessionId).catch(() => void 0);
		await runtime.client?.dispose();
		await this.store.recordEvent(runtime.workerId, "worker_runtime_closed", { reason }).catch(() => void 0);
		this.runtimes.delete(runtime.workerId);
		this.launchOptions.delete(runtime.workerId);
		this.pumpQueue();
	}
	async handleUpdate(runtime, notification) {
		const update = notification.update;
		if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") runtime.outputText = `${runtime.outputText}${update.content.text}`.slice(-131072);
		await this.store.appendAcpUpdate(runtime.workerId, jsonClone(notification)).catch(() => void 0);
	}
	handlePermission(runtime, request) {
		const requestId = newId("req");
		const operation = summarizeOperation(request);
		const nested = hasChildRequestMeta(request.toolCall);
		const summary = nested ? `[nested subagent] ${operation.title ?? request.toolCall.toolCallId}` : operation.title ?? request.toolCall.toolCallId;
		const promise = new Promise((resolve) => {
			this.pendingResolvers.set(pendingKey(runtime.workerId, requestId), {
				workerId: runtime.workerId,
				runtimeId: runtime.runtimeId,
				acpSessionId: runtime.acpSessionId,
				kind: "permission",
				resolve
			});
		});
		this.store.openRequest(runtime.workerId, {
			requestId,
			workerId: runtime.workerId,
			runtimeId: runtime.runtimeId,
			acpSessionId: runtime.acpSessionId,
			kind: "permission",
			summary,
			nested,
			authorityRevision: this.authority.revision,
			toolCallId: request.toolCall.toolCallId,
			operation,
			options: request.options.map((option) => ({
				optionId: option.optionId,
				name: option.name,
				kind: option.kind
			})),
			details: jsonClone(request)
		});
		return promise;
	}
	handleElicitation(runtime, request) {
		const requestId = newId("req");
		const promise = new Promise((resolve) => {
			this.pendingResolvers.set(pendingKey(runtime.workerId, requestId), {
				workerId: runtime.workerId,
				runtimeId: runtime.runtimeId,
				acpSessionId: runtime.acpSessionId,
				kind: "elicitation",
				resolve
			});
		});
		this.store.openRequest(runtime.workerId, {
			requestId,
			workerId: runtime.workerId,
			runtimeId: runtime.runtimeId,
			acpSessionId: runtime.acpSessionId,
			kind: "elicitation",
			summary: request.message,
			authorityRevision: this.authority.revision,
			details: jsonClone(request)
		});
		return promise;
	}
	async resolvePending(workerId, requestId, response, state, source, decision) {
		const key = pendingKey(workerId, requestId);
		const resolver = this.pendingResolvers.get(key);
		const runtime = this.runtimes.get(workerId);
		if (!resolver || !runtime || resolver.runtimeId !== runtime.runtimeId) throw new Error(`request ${requestId} is stale and must not be answered`);
		await this.store.beginRequestDecision({
			workerId,
			requestId,
			runtimeId: runtime.runtimeId,
			acpSessionId: runtime.acpSessionId,
			authorityRevision: this.authority.revision,
			decision,
			source
		});
		try {
			resolver.resolve(response);
			await this.store.recordDecisionDispatch({
				workerId,
				requestId,
				ok: true,
				transport: "acp"
			});
		} catch (error) {
			await this.store.recordDecisionDispatch({
				workerId,
				requestId,
				ok: false,
				transport: "acp",
				error
			});
			await this.store.closeRequest(workerId, requestId, "invalidated", response, errorInfo(error).message);
			throw error;
		}
		this.pendingResolvers.delete(key);
		await this.store.closeRequest(workerId, requestId, state, jsonClone(response));
		await this.patchCapabilities(workerId, resolver.kind === "permission" ? { permissionRequests: "supported" } : { questions: "supported" });
	}
	async invalidateOpenRequests(workerId, reason) {
		const worker = this.store.getWorker(workerId);
		if (!worker) return;
		for (const pending of worker.pendingRequests.filter((request) => request.state === "open" || request.state === "deciding")) {
			const key = pendingKey(workerId, pending.requestId);
			const resolver = this.pendingResolvers.get(key);
			const response = pending.kind === "permission" ? { outcome: { outcome: "cancelled" } } : { action: "cancel" };
			await this.store.closeRequest(workerId, pending.requestId, "invalidated", response, reason).catch(() => void 0);
			this.pendingResolvers.delete(key);
			resolver?.resolve(response);
		}
	}
	async handleConnectionClosed(runtime) {
		if (runtime.closing) return;
		const worker = this.store.getWorker(runtime.workerId);
		if (!worker || !activeWorkerStatuses.has(worker.status)) return;
		await this.invalidateOpenRequests(runtime.workerId, "ACP connection closed");
		await this.store.markDisconnected(runtime.workerId, "ACP connection closed unexpectedly");
		await this.cleanupRuntime(runtime, "connection closed");
	}
	async applySessionConfigOption(workerId, client, acpSessionId, runtime, category, value) {
		const aliases = category === "model" ? ["model"] : ["effort", "thought_level"];
		const option = findConfigOption(runtime.configOptions, category, aliases);
		if (!option) throw new Error(`requested ${category} ${value}, but OpenCode did not advertise a ${category} config option`);
		const values = option.type === "select" ? flattenConfigValues(option.options) : [];
		if (values.length > 0 && !values.includes(value)) throw new Error(`requested ${category} ${value} is not advertised by OpenCode: ${values.join(", ")}`);
		if (option.type === "boolean") return;
		const configured = await client.setConfigOption({
			sessionId: acpSessionId,
			configId: option.id,
			value
		});
		runtime.configOptions = configured.configOptions ?? runtime.configOptions;
		await this.store.recordEvent(workerId, "acp_config_applied", {
			configId: option.id,
			category,
			value,
			transport: "session/set_config_option",
			response: configured
		});
	}
	async applySessionAgent(workerId, client, acpSessionId, runtime, agent) {
		if (runtime.modes?.availableModes?.length) {
			if (!runtime.modes.availableModes.some((entry) => entry.id === agent)) throw new Error(`requested OpenCode agent ${agent} is not advertised: ${runtime.modes.availableModes.map((entry) => entry.id).join(", ")}`);
			const response = await client.setMode({
				sessionId: acpSessionId,
				modeId: agent
			});
			await this.store.recordEvent(workerId, "acp_config_applied", {
				configId: "mode",
				category: "mode",
				value: agent,
				transport: "session/set_mode",
				response
			});
			return;
		}
		const option = findConfigOption(runtime.configOptions, "mode", ["mode", "agent"]);
		if (!option) throw new Error(`OpenCode did not advertise an agent/mode config option for ${agent}`);
		const values = option.type === "select" ? flattenConfigValues(option.options) : [];
		if (values.length > 0 && !values.includes(agent)) throw new Error(`requested OpenCode agent ${agent} is not advertised: ${values.join(", ")}`);
		if (option.type === "boolean") return;
		const configured = await client.setConfigOption({
			sessionId: acpSessionId,
			configId: option.id,
			value: agent
		});
		runtime.configOptions = configured.configOptions ?? runtime.configOptions;
		await this.store.recordEvent(workerId, "acp_config_applied", {
			configId: option.id,
			category: "mode",
			value: agent,
			transport: "session/set_config_option",
			response: configured
		});
	}
	async failWorker(workerId, error) {
		const info = errorInfo(error);
		await this.store.recordEvent(workerId, "worker_failed", { error: {
			...info,
			at: isoNow()
		} }).catch(() => void 0);
	}
	async patchCapabilities(workerId, patch) {
		const worker = this.store.getWorker(workerId);
		if (!worker) return;
		await this.store.patchWorker(workerId, { capabilities: {
			...worker.capabilities,
			...patch
		} }).catch(() => void 0);
	}
	async patchEffectiveConfig(workerId, patch) {
		const worker = this.store.getWorker(workerId);
		if (!worker) return;
		await this.store.patchWorker(workerId, { effectiveConfig: {
			...worker.effectiveConfig ?? { updatedAt: isoNow() },
			...patch,
			updatedAt: isoNow()
		} });
	}
	requireWorker(workerId) {
		const worker = this.store.getWorker(workerId);
		if (!worker) throw new Error(`unknown worker: ${workerId}`);
		return worker;
	}
};
function provisionalLaunchMetadata(options) {
	return {
		runtime: "opencode",
		command: options.command ?? "@opencode/cli",
		args: [...options.args ?? []],
		commandResolution: options.command ? "explicit" : "packaged",
		agent: options.agent ?? options.mode,
		requestedModeAlias: options.mode,
		model: options.model,
		effort: options.effort,
		providerPolicy: options.providerPolicy ?? "opencode-go-only",
		envPassthrough: [...options.envPassthrough ?? []],
		envKeys: Object.keys(options.env ?? {}).sort(),
		configKeys: Object.keys(options.opencodeConfig ?? {}).sort(),
		wireProtocolVersion: 1,
		credentialKinds: [],
		additionalDirectories: options.additionalDirectories,
		clientServices: "minimal",
		nestedDelegation: options.nestedDelegation ?? "disabled"
	};
}
function pendingKey(workerId, requestId) {
	return `${workerId}:${requestId}`;
}
function findConfigOption(configOptions, category, aliases) {
	const names = /* @__PURE__ */ new Set([category, ...aliases]);
	return configOptions?.find((item) => item.category && names.has(item.category) || names.has(item.id));
}
function flattenConfigValues(options) {
	if (!options) return [];
	return options.flatMap((option) => "options" in option ? option.options.map((item) => item.value) : [option.value]);
}
function summarizeOperation(request) {
	const toolCall = request.toolCall;
	const raw = isRecord(toolCall.rawInput) ? toolCall.rawInput : void 0;
	const command = stringValue(raw?.command) ?? stringValue(raw?.cmd);
	const cwd = stringValue(raw?.cwd) ?? stringValue(raw?.workdir) ?? stringValue(raw?.workingDirectory);
	const paths = uniqueStrings([stringValue(raw?.file_path) ?? stringValue(raw?.filePath) ?? stringValue(raw?.path), ...(toolCall.locations ?? []).map((location) => location.path)]);
	const resources = uniqueStrings([
		stringValue(raw?.resource),
		stringValue(raw?.url),
		stringValue(raw?.pattern)
	]);
	const toolName = stringValue(toolCall.name) ?? stringValue(raw?.tool) ?? void 0;
	const action = inferAction(toolCall.kind, toolName);
	const rawInputKnown = raw !== void 0 && Object.keys(raw).length > 0;
	const materialScopeKnown = action === "shell" || action === "execute" ? Boolean(command) : action === "edit" || action === "write" || action === "patch" || action === "read" || action === "external_directory" ? paths.length > 0 || resources.length > 0 : rawInputKnown || paths.length > 0 || Boolean(command);
	const unknownFields = [];
	if (!rawInputKnown) unknownFields.push("rawInput");
	if ((action === "shell" || action === "execute") && !command) unknownFields.push("command");
	if (!materialScopeKnown) unknownFields.push("materialScope");
	return {
		title: toolCall.title ?? void 0,
		action,
		toolName,
		toolCallId: toolCall.toolCallId,
		command,
		cwd,
		paths,
		resources,
		rawInputKnown,
		materialScopeKnown,
		diffPreview: extractDiffPreview(toolCall.content),
		unknownFields
	};
}
function validateDecisionAuthority(pending, option, authority, decisionOptions = {}) {
	const operation = pending.operation;
	const persistent = option?.optionId === "always" || option?.kind === "allow_always" || /always/i.test(option?.name ?? "");
	if (persistent && !(authority.allowPersistentApprovals || decisionOptions.allowPersistent)) return {
		allowed: false,
		persistent,
		operation,
		reason: "persistent approvals require explicit authority and are disabled for this profile"
	};
	if (!operation) return {
		allowed: false,
		persistent,
		reason: "permission request has no structured operation summary"
	};
	const action = operation.action ?? "unknown";
	if (authority.deniedActions.includes(action)) return {
		allowed: false,
		persistent,
		operation,
		reason: `action ${action} is denied by authority profile`
	};
	if (!authority.allowedActions.includes(action)) return {
		allowed: false,
		persistent,
		operation,
		reason: `action ${action} is outside authority profile ${authority.profileName}`
	};
	if (!operation.materialScopeKnown) return {
		allowed: false,
		persistent,
		operation,
		reason: "material operation scope is unknown; refusing approval under the authority profile"
	};
	return {
		allowed: true,
		persistent,
		operation
	};
}
function inferAction(kind, toolName) {
	const kindText = typeof kind === "string" ? kind : void 0;
	const name = toolName?.toLowerCase();
	if (name === "bash" || name === "shell" || kindText === "execute") return "shell";
	if (name === "write") return "write";
	if (name === "patch" || name === "applypatch") return "patch";
	if (name === "edit") return "edit";
	if (name === "read") return "read";
	if (name === "webfetch") return "webfetch";
	if (name === "websearch") return "websearch";
	if (name === "task" || name === "subagent") return "subagent";
	return kindText ?? name;
}
function extractDiffPreview(content) {
	if (!Array.isArray(content)) return void 0;
	const diffs = content.filter((item) => isRecord(item) && item.type === "diff");
	return diffs.length ? jsonClone(diffs) : void 0;
}
function hasChildRequestMeta(toolCall) {
	const meta = toolCall._meta;
	if (!isRecord(meta)) return false;
	const opencode = meta.opencode;
	return isRecord(opencode) && Boolean(opencode.childSessionId || opencode.child);
}
function uniqueStrings(values) {
	return [...new Set(values.filter((value) => Boolean(value)))];
}
function stringValue(value) {
	return typeof value === "string" && value.length > 0 ? value : void 0;
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNestedAcpUpdate(event) {
	if (event.type !== "acp_update") return false;
	const update = event.data.update;
	return isRecord(update?._meta) && isRecord(update._meta.opencode) && Boolean(update._meta.opencode.child);
}
function collapseNestedAcpEvents(events) {
	return events.filter((event) => !isNestedAcpUpdate(event));
}
export { AcpProcess, AcpWorkerClient, DEFAULT_PROVIDER_POLICY, GitWorktreeManager, LangfuseExporter, OPENCODE_EXPECTED_VERSION, OpenCodeRuntime, PROVIDER_POLICIES, RuntimeRegistry, SUBSCRIPTION_PROVIDER_ID, WorkerManager, WorkerStore, activeWorkerStatuses, assertNonSecretOpenCodeConfig, byteLength, capJsonValue, collapseNestedAcpEvents, createDefaultRuntimeRegistry, createSimulatedAcpAgent, deepMergeConfig, defaultClientCapabilities, defaultLangfuseExporterConfig, defaultOpenCodeEnvPassthrough, defaultSupervisedOpenCodeConfig, errorInfo, initialVerification, isNestedAcpUpdate, isProviderPolicy, isoNow, jsonClone, modelNameSuffix, modelProviderId, modelSatisfiesProviderPolicy, newId, parseProviderPolicy, projectDevelopmentAuthority, redactJsonValue, redactPayload, safeUrlHost, selectPolicyCompliantModel, terminalWorkerStatuses, unverifiedCapabilities, workerEventTypes, workerStatuses };
