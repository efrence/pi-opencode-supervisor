import { spawn, type ChildProcess } from "node:child_process";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

export interface AcpProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  stderrLimitBytes?: number;
}

export interface AcpProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

export class AcpProcess {
  readonly child: ChildProcess;
  readonly stream: acp.Stream;
  readonly exit: Promise<AcpProcessExit>;
  private stderrText = "";
  private stderrTruncated = false;
  private readonly stderrLimitBytes: number;

  private constructor(child: ChildProcess, stderrLimitBytes: number) {
    this.child = child;
    this.stderrLimitBytes = stderrLimitBytes;
    if (!child.stdin || !child.stdout) {
      throw new Error("ACP child process requires piped stdin/stdout");
    }
    const input = Writable.toWeb(child.stdin);
    const output = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
    this.stream = acp.ndJsonStream(input, output);
    child.stderr?.on("data", (chunk: Buffer | string) => this.captureStderr(String(chunk)));
    this.exit = new Promise((resolve) => {
      let settled = false;
      const finish = (value: AcpProcessExit) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      child.once("error", (error) => finish({ code: null, signal: null, error }));
      child.once("exit", (code, signal) => finish({ code, signal }));
    });
  }

  static spawn(options: AcpProcessOptions): AcpProcess {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    return new AcpProcess(child, options.stderrLimitBytes ?? 64 * 1024);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get stderr(): { text: string; truncated: boolean } {
    return { text: this.stderrText, truncated: this.stderrTruncated };
  }

  async dispose(timeoutMs = 1500): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    try {
      this.child.stdin?.end();
    } catch {
      // The process may already have closed its side of the pipe.
    }
    this.kill("SIGTERM");
    const exited = await Promise.race([
      this.exit.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    if (!exited && this.child.exitCode === null && this.child.signalCode === null) {
      this.kill("SIGKILL");
      await Promise.race([this.exit, new Promise((resolve) => setTimeout(resolve, 250))]);
    }
    // Web streams backed by Node pipes can otherwise keep the supervisor event
    // loop alive after the child process group is already gone.
    try {
      this.child.stdin?.destroy();
      this.child.stdout?.destroy();
      this.child.stderr?.destroy();
    } catch {
      // Already closed.
    }
  }

  private kill(signal: NodeJS.Signals): void {
    try {
      if (process.platform !== "win32" && this.child.pid) process.kill(-this.child.pid, signal);
      else this.child.kill(signal);
    } catch {
      try {
        this.child.kill(signal);
      } catch {
        // Already gone.
      }
    }
  }

  private captureStderr(chunk: string): void {
    const remaining = this.stderrLimitBytes - this.stderrText.length;
    if (remaining > 0) this.stderrText += chunk.slice(0, remaining);
    if (chunk.length > remaining) this.stderrTruncated = true;
  }
}
