/**
 * The real-world side of the feedback command: opening a browser, running
 * the gh tool, reading answers from the terminal. Each piece takes the
 * process pieces it needs as arguments so it can be tested without them.
 *
 * @packageDocumentation
 */

import { spawn as nodeSpawn } from "node:child_process";
import { closeSync, constants, openSync, readSync, writeFileSync } from "node:fs";
import { decodeUtf8Fatal, decodeUtf8FatalPrefix } from "./boundedRead";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { runFeedback } from "./feedbackCli";
import { showStarLinks } from "./cliStarLinks";
import type { FeedbackIo, FeedbackRuntime, RunResult } from "./feedbackCli";

/** The slice of child_process.spawn that is used. */
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { readonly stdio: "ignore" | "pipe"; readonly detached?: boolean; readonly windowsHide: boolean; readonly timeout?: number },
) => SpawnedProcess;

/** The slice of a child process that is used. */
export interface SpawnedProcess {
  /** Listen for "error" (could not start) and "close" (finished). */
  on(event: "error" | "close", listener: (value: unknown) => void): unknown;
  /** Standard input, when piped. */
  readonly stdin: { end(data?: string): unknown; on(event: "error", listener: () => void): unknown } | null;
  /** Standard output, when piped. */
  readonly stdout: { on(event: "data", listener: (chunk: Uint8Array | string) => void): unknown } | null;
  /** Standard error, when piped. */
  readonly stderr: { on(event: "data", listener: (chunk: Uint8Array | string) => void): unknown } | null;
  /** Let the parent exit without waiting for it. */
  unref(): unknown;
}

/**
 * The command that opens a link in the default browser on a platform.
 *
 * @param os - Node.js platform name.
 * @param url - The link.
 * @returns The program and its arguments; no shell is involved.
 */
export function openCommand(os: string, url: string): { readonly command: string; readonly args: readonly string[] } {
  if (os === "darwin") return { command: "open", args: [url] };
  if (os === "win32") return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return { command: "xdg-open", args: [url] };
}

/** How long to wait for the opener to finish before treating it as launched, in milliseconds. */
const GH_TIMEOUT_MS = 30_000;
const OPEN_WAIT_MS = 1500;

/**
 * Open a GitHub link in the default browser, if there is one.
 *
 * @param url - Must start with https://github.com/.
 * @param os - Node.js platform name.
 * @param spawn - Starts a process.
 * @param waitMs - How long to wait for the opener to finish before treating it as running (browsers can outlive it).
 * @returns True when the opener started; false for another kind of link or no opener.
 */
export function openInBrowser(url: string, os: string, spawn: SpawnFn, waitMs = OPEN_WAIT_MS): Promise<boolean> {
  if (!url.startsWith("https://github.com/")) return Promise.resolve(false);
  const { command, args } = openCommand(os, url);
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true, timeout: waitMs });
      let settled = false;
      // Stay attached until the opener answers or the wait ends, so the program cannot exit with the answer unsettled.
      const settle = (opened: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.unref();
        resolve(opened);
      };
      const timer = setTimeout(() => {
        settle(true);
      }, waitMs);
      child.on("error", () => {
        settle(false);
      });
      child.on("close", (code) => {
        settle(code === 0);
      });
    } catch {
      resolve(false);
    }
  });
}

/**
 * Run the gh tool and collect its output.
 *
 * @param args - Arguments for gh.
 * @param input - Text for its standard input.
 * @param spawn - Starts a process.
 * @returns Exit code (null if gh could not start) and output.
 */
export function runGhTool(args: readonly string[], input: string | undefined, spawn: SpawnFn): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const finish = (code: number | null): void => {
      resolve({ code, stdout, stderr });
    };
    try {
      const child = spawn("gh", args, { stdio: "pipe", windowsHide: true, timeout: GH_TIMEOUT_MS });
      child.stdout?.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", () => {
        finish(null);
      });
      child.on("close", (code) => {
        finish(typeof code === "number" ? code : null);
      });
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(input);
    } catch {
      finish(null);
    }
  });
}

/**
 * Terminal input and output for the command.
 *
 * @param input - Where answers come from, usually standard input.
 * @param output - Standard output.
 * @param errors - Standard error.
 * @param isTTY - Whether a person is typing.
 * @returns Output functions and a question prompt that reads one line per answer.
 */
export function terminalIo(input: Readable, output: Writable, errors: Writable, isTTY: boolean): FeedbackIo & { readonly close: () => void } {
  const lines: string[] = [];
  const waiting: ((line: string) => void)[] = [];
  let closed = false;
  const reader = createInterface({ input });
  reader.on("line", (line): void => {
    const next = waiting.shift();
    if (next === undefined) lines.push(line);
    else next(line);
  });
  reader.on("close", (): void => {
    closed = true;
    for (const next of waiting.splice(0)) next("");
  });
  return {
    out: (text) => output.write(text),
    err: (text) => errors.write(text),
    interactive: isTTY,
    ask: (question): Promise<string> => {
      output.write(question);
      const queued = lines.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      if (closed) return Promise.resolve("");
      return new Promise((resolve) => waiting.push(resolve));
    },
    close: (): void => {
      reader.close();
    },
  };
}

/** The process pieces the command uses; tests pass fakes. */
export interface FeedbackProcess {
  /** Standard input. */
  readonly stdin: Readable & { readonly isTTY?: boolean };
  /** Standard output. */
  readonly stdout: Writable & { readonly isTTY?: boolean };
  /** Standard error. */
  readonly stderr: Writable;
  /** Node.js platform name. */
  readonly platform: string;
  /** Starts a process. */
  readonly spawn: SpawnFn;
}

/**
 * The running process's terminal streams, platform and process starter.
 *
 * @returns Pieces for {@link feedbackMain}.
 */
export function realProcess(): FeedbackProcess {
  return { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, platform: process.platform, spawn: nodeSpawn };
}

/**
 * Most bytes read from an attached log: four bytes per character of the 200,000 characters the
 * report keeps, so a huge log is never loaded whole.
 */
const MAX_ERROR_FILE_BYTES = 800_000;

/**
 * Read the start of a UTF-8 text file, at most {@link MAX_ERROR_FILE_BYTES} bytes.
 *
 * @param path - The file to read.
 * @returns The decoded start of the file.
 * @throws If the file cannot be opened or read.
 */
export function readFileStart(path: string): string {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const fd = openSync(path, constants.O_RDONLY | noFollow);
  try {
    const buffer = Buffer.alloc(MAX_ERROR_FILE_BYTES);
    // No position: pipes and other streams that cannot seek (/dev/stdin) are read from where they are.
    let bytes = 0;
    while (bytes < buffer.length) {
      const got = readSync(fd, buffer, bytes, buffer.length - bytes, null);
      if (got === 0) break;
      bytes += got;
    }
    const slice = buffer.subarray(0, bytes);
    return bytes === MAX_ERROR_FILE_BYTES ? decodeUtf8FatalPrefix(slice) : decodeUtf8Fatal(slice);
  } finally {
    closeSync(fd);
  }
}

/**
 * Run the feedback command against the real terminal, browser and gh tool.
 *
 * @param argv - Arguments after the word "feedback".
 * @param info - Package metadata, CLI command string, and optional editor.
 * @param proc - Process pieces, usually from {@link realProcess}.
 * @returns The exit code.
 */
export interface FeedbackMainInfo {
  readonly pkg: { readonly name: string; readonly version: string };
  readonly command: string;
  readonly editor?: string;
}

/** Run the interactive/CLI `feedback` subcommand with real or injected process I/O. */
export async function feedbackMain(
  argv: readonly string[],
  info: FeedbackMainInfo,
  proc: FeedbackProcess,
): Promise<number> {
  const { pkg, command, editor } = info;
  const io = terminalIo(proc.stdin, proc.stdout, proc.stderr, proc.stdin.isTTY === true);
  // Links only for a person at a terminal, never in CI or when output is piped (cliStarLinks.ts).
  const ioWithLinks: FeedbackIo = {
    ...io,
    starLinks: showStarLinks({
      stdoutIsTty: proc.stdout.isTTY === true,
      stdinIsTty: proc.stdin.isTTY === true,
      env: process.env,
      argv,
    }),
  };
  const runtime: FeedbackRuntime = {
    pkg,
    ...(editor === undefined ? {} : { editor }),
    readFile: (path) => readFileStart(path),
    writeFile: (path, text) => {
      writeFileSync(path, text, "utf8");
    },
    openUrl: (url) => openInBrowser(url, proc.platform, proc.spawn),
    runGh: (args, input) => runGhTool(args, input, proc.spawn),
  };
  try {
    return await runFeedback(argv, ioWithLinks, runtime, command);
  } finally {
    io.close();
  }
}
