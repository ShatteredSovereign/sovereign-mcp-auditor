/**
 * @file sourceScanner.ts
 * @description Run static analysis off the calling thread, with a deadline.
 *
 * The extension host runs every extension on one thread, so a scan there that
 * takes a minute freezes the editor for a minute. A {@link SourceScanner} sends
 * each scan to a worker thread (scanWorker.ts) and waits asynchronously. When a
 * scan passes its deadline, the worker is terminated (which stops even a regex
 * in the middle of a match) and the server gets a not-scanned result that says
 * why; the next scan starts a fresh worker. The worker also has a heap limit,
 * so a scan that runs out of memory fails the same way instead of taking the
 * editor down with it.
 *
 * Scans run one at a time, in the order requested.
 */

import * as fs from "fs";
import * as path from "path";
import { Worker } from "worker_threads";
import { analyzeServerSource, notScanned, type StaticAnalysisResult } from "./staticAnalyzer";

/** Scans server sources. Close it when done so its worker thread exits. */
export interface SourceScanner {
  /** Scan `sourcePath` (a file or folder) for `serverName`. Never rejects. */
  scan(serverName: string, sourcePath: string): Promise<StaticAnalysisResult>;
  /** Wait for the scans already requested, then stop the worker. Later scans resolve as not scanned. */
  close(): Promise<void>;
}

export interface SourceScannerOptions {
  /** Deadline for one server's scan. Default {@link DEFAULT_SCAN_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** The compiled worker script. Default: scanWorker.js next to this file. */
  readonly workerFile?: string;
  /** Heap limit of the worker, in MiB. Default {@link DEFAULT_WORKER_HEAP_MB}. */
  readonly maxHeapMb?: number;
}

/** @internal Message to the worker. */
export interface ScanRequest {
  readonly id: number;
  readonly serverName: string;
  readonly sourcePath: string;
}

/** @internal Message from the worker. */
export type ScanReply = { readonly id: number; readonly result: StaticAnalysisResult } | { readonly id: number; readonly error: string };

/** One server's scan may take this long before it is stopped. A folder of many files at the per-file budget is the slow case. */
export const DEFAULT_SCAN_TIMEOUT_MS = 30_000;
/** Plenty for a 2 MB file and its findings; well short of what would hurt the editor. */
export const DEFAULT_WORKER_HEAP_MB = 512;

/** A scanner that runs each scan in a worker thread with a deadline. */
export function createSourceScanner(options: SourceScannerOptions = {}): SourceScanner {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS;
  const workerFile = options.workerFile ?? path.join(__dirname, "scanWorker.js");
  const maxHeapMb = options.maxHeapMb ?? DEFAULT_WORKER_HEAP_MB;
  let worker: Worker | undefined;
  let nextId = 1;
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;

  const stopWorker = async (): Promise<void> => {
    const current = worker;
    worker = undefined;
    if (current) await current.terminate();
  };

  const startWorker = (): Worker => {
    const started = new Worker(workerFile, { resourceLimits: { maxOldGenerationSizeMb: maxHeapMb } });
    // An idle worker that fails must not throw into the host as an unhandled
    // 'error' event; the next scan simply starts a new one.
    const forget = (): void => {
      if (worker === started) worker = undefined;
    };
    started.on("error", forget);
    started.on("exit", forget);
    // A scanner someone forgot to close must not keep the editor or the CLI alive.
    started.unref();
    return started;
  };

  const runOne = (serverName: string, sourcePath: string): Promise<StaticAnalysisResult> => {
    if (closed) return Promise.resolve(notScanned(serverName, sourcePath, "the scanner was closed"));
    if (!fs.existsSync(workerFile)) return Promise.resolve(notScanned(serverName, sourcePath, `the scanner is missing (${path.basename(workerFile)})`));
    const active = (worker ??= startWorker());
    const id = nextId++;
    return new Promise<StaticAnalysisResult>((resolve) => {
      const finish = (result: StaticAnalysisResult, restart: boolean): void => {
        clearTimeout(timer);
        active.off("message", onMessage);
        active.off("error", onError);
        active.off("exit", onExit);
        if (restart && worker === active) void stopWorker();
        resolve(result);
      };
      const onMessage = (reply: ScanReply): void => {
        if (reply.id !== id) return;
        finish("result" in reply ? reply.result : notScanned(serverName, sourcePath, `the scan failed: ${reply.error}`), false);
      };
      const onError = (err: Error): void => finish(notScanned(serverName, sourcePath, `the scan failed: ${err.message}`), true);
      const onExit = (): void => finish(notScanned(serverName, sourcePath, "the scanner stopped before it finished"), true);
      const timer = setTimeout(
        () => finish(notScanned(serverName, sourcePath, `the scan took longer than ${timeoutMs / 1000} s and was stopped`), true),
        timeoutMs
      );
      active.on("message", onMessage);
      active.once("error", onError);
      active.once("exit", onExit);
      const request: ScanRequest = { id, serverName, sourcePath };
      active.postMessage(request);
    });
  };

  return {
    scan(serverName, sourcePath) {
      const result = queue.then(() => runOne(serverName, sourcePath));
      queue = result;
      return result;
    },
    async close() {
      await queue;
      closed = true;
      await stopWorker();
    },
  };
}

/**
 * A scanner that runs on the calling thread, with no deadline. For tests and
 * for callers that have no worker script; the extension and the CLI use
 * {@link createSourceScanner}.
 */
export function createInThreadScanner(): SourceScanner {
  return {
    scan: (serverName, sourcePath) => Promise.resolve(analyzeServerSource(serverName, sourcePath)),
    close: () => Promise.resolve(),
  };
}
