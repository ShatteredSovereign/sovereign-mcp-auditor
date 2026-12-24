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

/** Configuration options for {@link createSourceScanner}. */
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
interface ScannerState {
  readonly timeoutMs: number;
  readonly workerFile: string;
  readonly maxHeapMb: number;
  worker: Worker | undefined;
  nextId: number;
  queue: Promise<unknown>;
  closed: boolean;
}

function runQueuedScan(state: ScannerState, serverName: string, sourcePath: string): Promise<StaticAnalysisResult> {
  const guard = checkScannerReady(state.closed, state.workerFile, serverName, sourcePath);
  if (guard) return Promise.resolve(guard);
  const active = (state.worker ??= spawnScanWorker(state.workerFile, state.maxHeapMb, (w) => { if (state.worker === w) state.worker = undefined; }));
  return dispatchWorkerScan(active, { id: state.nextId++, serverName, sourcePath }, state.timeoutMs, () => {
    if (state.worker === active) void terminateWorker(state.worker, () => { state.worker = undefined; });
  });
}

/** Create a worker-thread source scanner with per-server deadlines and heap bounds. */
export function createSourceScanner(options: SourceScannerOptions = {}): SourceScanner {
  const state: ScannerState = {
    timeoutMs: options.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS,
    workerFile: options.workerFile ?? path.join(__dirname, "scanWorker.js"),
    maxHeapMb: options.maxHeapMb ?? DEFAULT_WORKER_HEAP_MB,
    worker: undefined,
    nextId: 1,
    queue: Promise.resolve(),
    closed: false,
  };
  return {
    scan(serverName, sourcePath) {
      const result = state.queue.then(() => runQueuedScan(state, serverName, sourcePath));
      state.queue = result;
      return result;
    },
    async close() {
      await state.queue;
      state.closed = true;
      await terminateWorker(state.worker, () => { state.worker = undefined; });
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

function dispatchWorkerScan(
  active: Worker,
  request: ScanRequest,
  timeoutMs: number,
  onRestart: () => void,
): Promise<StaticAnalysisResult> {
  return new Promise<StaticAnalysisResult>((resolve) => {
    const finish = (result: StaticAnalysisResult, restart: boolean): void => {
      clearTimeout(timer);
      active.off("message", onMessage);
      active.off("error", onError);
      active.off("exit", onExit);
      if (restart) onRestart();
      resolve(result);
    };
    const onMessage = (reply: ScanReply): void => {
      if (reply.id === request.id) finish(replyToResult(reply, request), false);
    };
    const onError = (err: Error): void => finish(notScanned(request.serverName, request.sourcePath, `the scan failed: ${err.message}`), true);
    const onExit = (): void => finish(notScanned(request.serverName, request.sourcePath, "the scanner stopped before it finished"), true);
    const timer = setTimeout(
      () => finish(notScanned(request.serverName, request.sourcePath, `the scan took longer than ${timeoutMs / 1000} s and was stopped`), true),
      timeoutMs,
    );
    active.on("message", onMessage);
    active.once("error", onError);
    active.once("exit", onExit);
    active.postMessage(request);
  });
}

function replyToResult(reply: ScanReply, req: ScanRequest): StaticAnalysisResult {
  return "result" in reply ? reply.result : notScanned(req.serverName, req.sourcePath, `the scan failed: ${reply.error}`);
}

function checkScannerReady(closed: boolean, workerFile: string, serverName: string, sourcePath: string): StaticAnalysisResult | null {
  if (closed) return notScanned(serverName, sourcePath, "the scanner was closed");
  return fs.existsSync(workerFile) ? null : notScanned(serverName, sourcePath, `the scanner is missing (${path.basename(workerFile)})`);
}

function spawnScanWorker(workerFile: string, maxHeapMb: number, onForget: (w: Worker) => void): Worker {
  const started = new Worker(workerFile, { resourceLimits: { maxOldGenerationSizeMb: maxHeapMb } });
  started.on("error", () => onForget(started));
  started.on("exit", () => onForget(started));
  started.unref();
  return started;
}

async function terminateWorker(active: Worker | undefined, clear: () => void): Promise<void> {
  clear();
  if (!active) return;
  try { await active.terminate(); } catch { /* already gone */ }
}
