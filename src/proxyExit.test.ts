/**
 * When the proxy exits after the real server has (proxyExit.js). The server,
 * the output streams and the timer are fakes, so each ordering the operating
 * system can produce is replayed exactly; proxyProcess.test.ts checks the same
 * behaviour with real processes.
 */
import { EventEmitter } from "events";
import { createRequire } from "module";
import { Writable } from "stream";
import { describe, expect, it } from "vitest";

const proxyExit = createRequire(__filename)("./proxyExit.js") as {
  exitAfterChild: (
    child: EventEmitter,
    options: {
      outputs: Writable[];
      exit: (code: number) => void;
      timeoutMs?: number;
      setTimer?: (fn: () => void, ms: number) => unknown;
      clearTimer?: (timer: unknown) => void;
    }
  ) => void;
  exitCodeFor: (code: number | null, signal: string | null, signals?: Record<string, number>) => number;
  DRAIN_TIMEOUT_MS: number;
};
const { exitAfterChild, exitCodeFor, DRAIN_TIMEOUT_MS } = proxyExit;

/** An output whose writes complete only when the test says so, like a pipe nobody is reading. */
function slowOutput(): { stream: Writable; release: () => void } {
  const waiting: Array<() => void> = [];
  const stream = new Writable({
    write(_chunk, _encoding, callback) {
      waiting.push(() => callback());
    },
  });
  return { stream, release: () => { while (waiting.length > 0) waiting.shift()?.(); } };
}

/** A timer the test fires by hand. */
function manualTimer(): { setTimer: (fn: () => void, ms: number) => unknown; clearTimer: (t: unknown) => void; fire: () => void; ms: () => number | undefined; cleared: () => boolean } {
  let pending: (() => void) | undefined;
  let delay: number | undefined;
  let cleared = false;
  return {
    setTimer: (fn, ms) => { pending = fn; delay = ms; return "timer"; },
    clearTimer: () => { cleared = true; },
    fire: () => pending?.(),
    ms: () => delay,
    cleared: () => cleared,
  };
}

/** Let promise callbacks and stream callbacks run. */
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

function setup(outputs: Writable[] = []) {
  const child = new EventEmitter();
  const exits: number[] = [];
  const timer = manualTimer();
  exitAfterChild(child, { outputs, exit: (code) => exits.push(code), setTimer: timer.setTimer, clearTimer: timer.clearTimer });
  return { child, exits, timer };
}

describe("exitAfterChild", () => {
  it("does not exit when the server exits, only once its output has closed and been flushed", async () => {
    const out = slowOutput();
    const { child, exits, timer } = setup([out.stream]);
    out.stream.write("the server's last message\n");

    child.emit("exit", 0, null);
    await settle();
    expect(exits).toEqual([]);

    child.emit("close", 0, null);
    await settle();
    expect(exits).toEqual([]); // still queued: nobody has read it

    out.release();
    await settle();
    out.release(); // the flush marker itself
    await settle();
    expect(exits).toEqual([0]);
    expect(timer.cleared()).toBe(true);
  });

  it("keeps the server's exit code", async () => {
    const { child, exits } = setup();
    child.emit("exit", 3, null);
    child.emit("close", 3, null);
    await settle();
    expect(exits).toEqual([3]);
  });

  it("exits anyway a bounded time after the server exits if its output never closes", async () => {
    // A grandchild that inherited the server's stdout can keep it open forever.
    const { child, exits, timer } = setup();
    child.emit("exit", 4, null);
    await settle();
    expect(exits).toEqual([]);
    expect(timer.ms()).toBe(DRAIN_TIMEOUT_MS);

    timer.fire();
    expect(exits).toEqual([4]);
  });

  it("exits anyway a bounded time after the server exits if the AI tool never reads", async () => {
    const out = slowOutput();
    const { child, exits, timer } = setup([out.stream]);
    out.stream.write("never read\n");
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    await settle();
    expect(exits).toEqual([]);

    timer.fire();
    expect(exits).toEqual([0]);
  });

  it("exits only once, even if the flush finishes after the timeout", async () => {
    const out = slowOutput();
    const { child, exits, timer } = setup([out.stream]);
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    timer.fire();
    out.release();
    await settle();
    expect(exits).toEqual([0]);
  });

  it("does not wait on an output that is already destroyed or ended", async () => {
    const destroyed = new Writable({ write: () => undefined });
    destroyed.destroy();
    const ended = new Writable({ write: (_c, _e, cb) => cb() });
    ended.end();
    const { child, exits } = setup([destroyed, ended]);
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    await settle();
    expect(exits).toEqual([0]);
  });

  it("does not wait on an output whose write fails (the AI tool hung up)", async () => {
    const broken = new Writable({ write: (_c, _e, cb) => cb(new Error("EPIPE")) });
    broken.on("error", () => undefined);
    const { child, exits } = setup([broken]);
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    await settle();
    expect(exits).toEqual([0]);
  });

  it("does not wait on an output that throws when written to", async () => {
    const throwing = { destroyed: false, writableEnded: false, write: () => { throw new Error("closed"); } } as unknown as Writable;
    const { child, exits } = setup([throwing]);
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    await settle();
    expect(exits).toEqual([0]);
  });
});

describe("exitCodeFor", () => {
  it("passes the server's own code through, including 0", () => {
    expect(exitCodeFor(0, null)).toBe(0);
    expect(exitCodeFor(7, null)).toBe(7);
  });

  it("reports a server killed by a signal as 128 + the signal number, not success", () => {
    expect(exitCodeFor(null, "SIGTERM", { SIGTERM: 15 })).toBe(143);
    expect(exitCodeFor(null, "SIGKILL", { SIGKILL: 9 })).toBe(137);
  });

  it("reports failure when there is neither a code nor a known signal", () => {
    expect(exitCodeFor(null, null)).toBe(1);
    expect(exitCodeFor(null, "SIGNOPE", {})).toBe(1);
  });
});
