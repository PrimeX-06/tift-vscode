import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

export interface CancellationTokenLike {
  isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}

export interface ProcessResult {
  exitCode: number | null;
  stdout: string;
  bytes: Buffer;
  stderr: string;
  durationMs: number;
  error?: Error;
  cancelled: boolean;
}

export function runTift(
  executable: string,
  args: string[],
  input: string | Uint8Array,
  cwd: string,
  token?: CancellationTokenLike,
  chapterContext = false,
  editorEncoding?: string,
): Promise<ProcessResult> {
  const started = performance.now();

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let stderr = "";
    let processError: Error | undefined;
    let cancelled = token?.isCancellationRequested ?? false;
    let settled = false;
    let cancellationSubscription: { dispose(): void } | undefined;

    const child = spawn(executable, args, {
      cwd,
      env: { ...process.env, TIFT_CHAPTER_CONTEXT: chapterContext ? "1" : "0", TIFT_EDITOR_ENCODING: editorEncoding },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const finish = (exitCode: number | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      cancellationSubscription?.dispose();
      const bytes = Buffer.concat(chunks);
      resolve({
        exitCode,
        bytes,
        get stdout() { return bytes.toString("utf8"); },
        stderr,
        durationMs: performance.now() - started,
        ...(processError ? { error: processError } : {}),
        cancelled,
      });
    };

    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") {
        processError ??= error;
      }
    });
    child.on("error", (error) => {
      processError = error;
      finish(null);
    });
    child.on("close", (exitCode) => finish(exitCode));

    if (token) {
      cancellationSubscription = token.onCancellationRequested(() => {
        cancelled = true;
        child.kill();
      });
      if (cancelled) {
        child.kill();
      }
    }

    if (!cancelled) {
      child.stdin.end(input);
    }
  });
}
