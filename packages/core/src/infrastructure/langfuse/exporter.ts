import { createHash } from "node:crypto";
import type { WorkerEvent } from "../../domain/worker/types.js";
import { errorInfo, isoNow } from "../../shared/json.js";
import type { WorkerStore } from "../persistence/worker-store.js";
import { redactPayload } from "./redaction.js";
import {
  defaultLangfuseExporterConfig,
  type LangfuseExporterConfig,
  type LangfuseExporterStats,
} from "./types.js";

/** Small optional OTLP/HTTP exporter. Telemetry is deliberately outside the
 * worker control path: failures only affect these local stats. */
export class LangfuseExporter {
  readonly enabled: boolean;
  private readonly config: LangfuseExporterConfig;
  private readonly queue: WorkerEvent[] = [];
  private readonly unsubscribe: () => void;
  private timer?: NodeJS.Timeout;
  private flushing = false;
  private sent = 0;
  private dropped = 0;
  private failed = 0;
  private lastError?: string;
  private lastFlushAt?: string;

  constructor(options: {
    store: WorkerStore;
    config?: Partial<LangfuseExporterConfig>;
    stateDir?: string;
  }) {
    this.config = { ...defaultLangfuseExporterConfig, ...options.config };
    this.enabled = Boolean(
      this.config.enabled && this.config.host && this.config.publicKey && this.config.secretKey,
    );
    this.unsubscribe = options.store.onEvent((event) => this.enqueue(event));
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.config.flushIntervalMs ?? 5_000);
    this.timer.unref?.();
  }

  enqueue(event: WorkerEvent): void {
    if (!this.enabled) return;
    if (this.queue.length >= (this.config.maxQueuedEvents ?? 500)) {
      this.dropped += 1;
      return;
    }
    this.queue.push(event);
  }

  async flush(): Promise<void> {
    if (!this.enabled || this.flushing || this.queue.length === 0) return;
    this.flushing = true;
    const batch = this.queue.splice(0, 100);
    try {
      const auth = Buffer.from(`${this.config.publicKey}:${this.config.secretKey}`).toString(
        "base64",
      );
      const response = await fetch(
        `${this.config.host.replace(/\/$/, "")}/api/public/otel/v1/traces`,
        {
          method: "POST",
          headers: {
            authorization: `Basic ${auth}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ resourceSpans: batch.map((event) => this.eventSpan(event)) }),
          signal: AbortSignal.timeout(10_000),
        },
      );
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

  stats(): LangfuseExporterStats {
    return {
      enabled: this.enabled,
      queued: this.queue.length,
      sent: this.sent,
      dropped: this.dropped,
      failed: this.failed,
      lastError: this.lastError,
      lastFlushAt: this.lastFlushAt,
    };
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush().catch(() => undefined);
    this.unsubscribe();
  }

  private eventSpan(event: WorkerEvent) {
    const traceId = createHash("sha256")
      .update(`worker:${event.workerId}`)
      .digest("hex")
      .slice(0, 32);
    const spanId = createHash("sha256").update(event.eventId).digest("hex").slice(0, 16);
    const timeUnixNano = `${Date.parse(event.timestamp)}000000`;
    const attributes = Object.entries({
      "worker.id": event.workerId,
      "worker.event.type": event.type,
      "worker.event.sequence": event.sequence,
      "worker.event.data": this.config.exportPayloads
        ? JSON.stringify(redactPayload(event.data))
        : undefined,
    }).filter(([, value]) => value !== undefined);
    return {
      resource: {
        attributes: [{ key: "service.name", value: { stringValue: "pi-opencode-supervisor" } }],
      },
      scopeSpans: [
        {
          scope: { name: "pi-opencode-supervisor" },
          spans: [
            {
              traceId,
              spanId,
              name: event.type,
              startTimeUnixNano: timeUnixNano,
              endTimeUnixNano: timeUnixNano,
              attributes: attributes.map(([key, value]) => ({ key, value: attributeValue(value) })),
            },
          ],
        },
      ],
    };
  }
}

function attributeValue(value: unknown) {
  if (typeof value === "number") return { intValue: Math.trunc(value) };
  return { stringValue: String(value) };
}
