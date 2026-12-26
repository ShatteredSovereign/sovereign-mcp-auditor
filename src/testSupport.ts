/**
 * @file testSupport.ts
 * @description Helpers shared by the test files: temporary directories and a
 * builder for proxied server entries, stream reading and regex timing. Not part
 * of the shipped extension.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Readable } from "stream";
import { Worker } from "worker_threads";

/** Create an empty temporary directory. The caller removes it with {@link removeDir}. */
const DEFAULT_WAIT_TIMEOUT_MS = 4_000;

/** Create an isolated temporary directory for tests and return its path. */
export function makeTempDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `mcp-auditor-${label}-`));
}

/** Remove a directory created by {@link makeTempDir}. */
export function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Write `value` as JSON to `dir/name` and return the path. */
export function writeJson(dir: string, name: string, value: unknown): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf-8");
  return file;
}

/** Read `file` back as parsed JSON. */
export function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
}

/** The `command`/`args` pair of an entry the auditor proxy has wrapped. */
export function proxiedEntry(name: string, command: string, args: string[]): { command: string; args: string[] } {
  return {
    command: "node",
    args: [
      "/ext/src/mcpProxy.js",
      "--server", name,
      "--ipc", "/tmp/auditor.sock",
      "--", command, ...args,
    ],
  };
}

/**
 * Read `stream` as UTF-8 text until `done` accepts everything read so far, and
 * resolve with that text. It reacts to each chunk as it arrives, with no
 * polling or timer, so a test waits exactly as long as the output takes; the
 * test's own timeout is the only deadline. If the stream ends, closes or fails
 * before `done` is satisfied, the promise rejects and says how much arrived,
 * so a short output fails at once instead of timing out. Whatever arrives after
 * `done` is satisfied is not read.
 */
export function readUntil(stream: Readable, done: (text: string) => boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    // setEncoding decodes across chunk boundaries, so a character split between
    // two chunks arrives whole.
    const onData = (chunk: string): void => {
      text += chunk;
      if (done(text)) settle(() => resolve(text));
    };
    const onEnd = (): void => settle(() => reject(new Error(`stream ended after ${String(text.length)} characters, before the expected output`)));
    const onError = (err: Error): void => settle(() => reject(err));
    const settle = (finish: () => void): void => {
      stream.off("data", onData).off("end", onEnd).off("close", onEnd).off("error", onError);
      finish();
    };
    stream.setEncoding("utf8");
    stream.on("data", onData).on("end", onEnd).on("close", onEnd).on("error", onError);
    // A stream paused on purpose does not flow again just because a listener
    // was added, so start it explicitly.
    stream.resume();
  });
}

/**
 * The compiled scan worker. `npm test` compiles first (the `pretest` script),
 * because a worker thread runs JavaScript, not the TypeScript vitest loads.
 */
export const COMPILED_SCAN_WORKER = path.join(__dirname, "..", "out", "scanWorker.js");

/** A named input for a timing test. */
export type LabelledInput = readonly [label: string, text: string];

/** The slowest input a timing test saw. */
export interface Timing {
  worstLabel: string;
  worstMs: number;
}

// Plain JavaScript so the worker needs no TypeScript loader. `run` is the
// source of a function `(text) => void`; it is timed on every input.
const TIMING_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { setup, inputs } = workerData;
const run = new Function("require", setup)(require);
const timeOnce = (text) => {
  const started = performance.now();
  try { run(text); } catch { /* a parser may reject the input; only the time matters */ }
  return performance.now() - started;
};
// Warm up on a full-size hostile input, not a short string, so the JIT has
// compiled the hot path before the first timed call.
const warmUp = inputs.length > 0 ? inputs[0][1] : "warm-up";
for (let i = 0; i < 3; i += 1) timeOnce(warmUp);
const first = inputs.map(([label, text]) => [label, text, timeOnce(text)]);
// A single sample can include a GC pause or a scheduler stall on a shared CI
// runner. An input that is far slower than the typical input is timed again
// and judged by the median of five samples. A real ReDoS or quadratic path is
// slow on every sample, so its median stays slow; a one-off stall is outvoted.
const sorted = first.map((entry) => entry[2]).sort((a, b) => a - b);
const typical = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 0;
const outlierMs = Math.max(typical * 4, typical + 50);
const times = [];
for (const [label, text, ms] of first) {
  if (ms <= outlierMs) {
    times.push([label, ms]);
    continue;
  }
  const samples = [ms];
  for (let i = 0; i < 4; i += 1) samples.push(timeOnce(text));
  samples.sort((a, b) => a - b);
  times.push([label, samples[2]]);
}
parentPort.postMessage(times);
`;

/**
 * Time `setup`'s function on every input in a worker thread.
 *
 * A catastrophic regex blocks the thread it runs on, so timing it in the test
 * itself would hang the suite instead of failing it. In a worker the deadline
 * still fires: the worker is terminated and the promise rejects. The default
 * deadline sits under vitest's 5 s test timeout so this message is the one shown.
 *
 * @param setup body of a function that receives `require` and returns `(text) => void`
 */
export async function timeInWorker(setup: string, inputs: readonly LabelledInput[], what: string, deadlineMs = DEFAULT_WAIT_TIMEOUT_MS): Promise<Timing> {
  const worker = new Worker(TIMING_WORKER, { eval: true, workerData: { setup, inputs } });
  let timer: NodeJS.Timeout | undefined;
  try {
    const times = await new Promise<[string, number][]>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not finish within ${String(deadlineMs)} ms (catastrophic backtracking?)`)), deadlineMs);
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    let worst: Timing = { worstLabel: "", worstMs: 0 };
    for (const [label, ms] of times) if (ms >= worst.worstMs) worst = { worstLabel: label, worstMs: ms };
    return worst;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

/** Time `pattern` run to exhaustion (every match, as the scanner lists them) on every input. */
export function timeRegex(pattern: RegExp, inputs: readonly LabelledInput[], deadlineMs?: number): Promise<Timing> {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const setup = `const p = new RegExp(${JSON.stringify(pattern.source)}, ${JSON.stringify(flags)});
return (text) => { for (const m of text.matchAll(p)) void m; };`;
  return timeInWorker(setup, inputs, `/${pattern.source}/`, deadlineMs);
}

/** Length of every hostile input: big enough that a quadratic pattern takes seconds. */
export const HOSTILE_LENGTH = 50_000;

const FILLERS = [" ", "\t", "\n", "a", "Z", "0", "_", "-", ".", ",", "'", '"', "`", "(", ")", "[", "{", "$", "=", ":", "/", "\\", "+", "<", "#", "%", "&", "@"];

/**
 * Inputs shaped to make a backtracking regex slow: one character repeated,
 * and every word the pattern itself contains followed by a long run (the
 * `SELECT` + 10,000 spaces that froze the old SQL rule), or repeated with a
 * separator (the `token` repeated that made the credential rule quadratic).
 */
export function hostileInputs(pattern?: RegExp): LabelledInput[] {
  const fill = (unit: string): string => unit.repeat(Math.ceil(HOSTILE_LENGTH / unit.length)).slice(0, HOSTILE_LENGTH);
  const inputs: LabelledInput[] = FILLERS.map((c) => [`${JSON.stringify(c)} x ${HOSTILE_LENGTH}`, fill(c)]);
  inputs.push(["mixed word characters", fill("aZ0_")], ["spaces and words", fill("a b ")]);
  const words = new Set((pattern?.source.replace(/\\[a-zA-Z]/g, " ") ?? "").match(/[A-Za-z_]{2,}/g) ?? []);
  for (const word of words) {
    for (const run of [" ", "a", "_", "(", "'"]) inputs.push([`${word} then ${JSON.stringify(run)} x ${HOSTILE_LENGTH}`, word + fill(run)]);
    for (const sep of [" ", "=", "", "'", "(", "."]) inputs.push([`(${word}${JSON.stringify(sep)}) repeated`, fill(word + sep)]);
  }
  return inputs;
}
