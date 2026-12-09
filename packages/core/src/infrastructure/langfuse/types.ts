export interface LangfuseExporterConfig {
  enabled: boolean;
  host: string;
  publicKey: string;
  secretKey: string;
  exportPayloads: boolean;
  maxQueuedEvents?: number;
  flushIntervalMs?: number;
}

export interface LangfuseExporterStats {
  enabled: boolean;
  queued: number;
  sent: number;
  dropped: number;
  failed: number;
  lastError?: string;
  lastFlushAt?: string;
}

export const defaultLangfuseExporterConfig: LangfuseExporterConfig = {
  enabled: false,
  host: "https://cloud.langfuse.com",
  publicKey: "",
  secretKey: "",
  exportPayloads: false,
  maxQueuedEvents: 500,
  flushIntervalMs: 5_000,
};
