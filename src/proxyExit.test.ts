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
  childStopper: (
    child: EventEmitter & { kill: (signal: string) => boolean },
    options?: { timeoutMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (timer: unknown) => void }
  ) => (signal: string) => void;
  forwardSignals: (target: { on: (signal: string, listener: () => void) => unknown }, stop: (signal: string) => void, signals?: readonly string[]) => void;
  serverInputWriter: (input: Writable) => (chunk: Buffer | string) => void;
  onClientHangup: (
    output: EventEmitter,
    options: { child: { stdin: { end: () => void } | null }; stop: (signal: string) => void; timeoutMs?: number; setTimer?: (fn: () => void, ms: number) => unknown }
  ) => () => boolean;
  DRAIN_TIMEOUT_MS: number;
  FORWARDED_SIGNALS: readonly string[];
};
const { exitAfterChild, exitCodeFor, childStopper, forwardSignals, onClientHangup, DRAIN_TIMEOUT_MS, FORWARDED_SIGNALS } = proxyExit;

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

/** A server that records the signals it is sent. `throws` makes kill fail, as for a process that has already gone. */
function killableChild(throws = false): EventEmitter & { kill: (signal: string) => boolean; signals: string[] } {
  const child = new EventEmitter() as EventEmitter & { kill: (signal: string) => boolean; signals: string[] };
  child.signals = [];
  child.kill = (signal: string) => {
    if (throws) throw new Error("ESRCH");
    child.signals.push(signal);
    return true;
  };
  return child;
}

describe("childStopper", () => {
  it("sends the signal once, and SIGKILL only if the server is still running after the timeout", () => {
    const child = killableChild();
    const timer = manualTimer();
    const stop = childStopper(child, { setTimer: timer.setTimer, clearTimer: timer.clearTimer });
    stop("SIGTERM");
    stop("SIGINT");
    expect(child.signals).toEqual(["SIGTERM"]);
    expect(timer.ms()).toBe(DRAIN_TIMEOUT_MS);
    timer.fire();
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("does not escalate, or signal at all, once the server has exited", () => {
    const child = killableChild();
    const timer = manualTimer();
    const stop = childStopper(child, { setTimer: timer.setTimer, clearTimer: timer.clearTimer });
    stop("SIGTERM");
    child.emit("exit", null, "SIGTERM");
    expect(timer.cleared()).toBe(true);
    timer.fire();
    expect(child.signals).toEqual(["SIGTERM"]);

    const exited = killableChild();
    const later = childStopper(exited, { setTimer: timer.setTimer, clearTimer: timer.clearTimer });
    exited.emit("exit", 0, null);
    later("SIGTERM");
    expect(exited.signals).toEqual([]);
  });

  it("does not throw when the server is already gone", () => {
    const timer = manualTimer();
    const stop = childStopper(killableChild(true), { setTimer: timer.setTimer, clearTimer: timer.clearTimer });
    expect(() => { stop("SIGTERM"); timer.fire(); }).not.toThrow();
  });
});

describe("forwardSignals", () => {
  it("passes SIGTERM, SIGINT and SIGHUP on to the server", () => {
    const target = new EventEmitter();
    const sent: string[] = [];
    forwardSignals(target, (signal) => sent.push(signal));
    for (const signal of FORWARDED_SIGNALS) target.emit(signal);
    expect(sent).toEqual(["SIGTERM", "SIGINT", "SIGHUP"]);
  });

  it("skips a signal the platform cannot listen for", () => {
    const target = { on: (signal: string) => { if (signal === "SIGTERM") throw new Error("not supported"); } };
    expect(() => forwardSignals(target, () => undefined)).not.toThrow();
  });
});

describe("onClientHangup", () => {
  function setupHangup(stdinEndThrows = false) {
    const output = new EventEmitter();
    const ended: number[] = [];
    const stops: string[] = [];
    const timer = manualTimer();
    const stdin = { end: () => { if (stdinEndThrows) throw new Error("closed"); ended.push(1); } };
    const gone = onClientHangup(output, { child: { stdin }, stop: (s) => stops.push(s), setTimer: timer.setTimer });
    return { output, ended, stops, timer, gone };
  }

  it("turns a write error into the end of the session: the server's input ends, then it is stopped", () => {
    const { output, ended, stops, timer, gone } = setupHangup();
    expect(gone()).toBe(false);
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    expect(() => output.emit("error", epipe)).not.toThrow();
    output.emit("error", epipe);
    expect(gone()).toBe(true);
    expect(ended).toEqual([1]);
    expect(stops).toEqual([]);
    expect(timer.ms()).toBe(DRAIN_TIMEOUT_MS);
    timer.fire();
    expect(stops).toEqual(["SIGTERM"]);
  });

  it("still stops the server when its input is already closed", () => {
    const { output, stops, timer } = setupHangup(true);
    expect(() => output.emit("error", new Error("EPIPE"))).not.toThrow();
    timer.fire();
    expect(stops).toEqual(["SIGTERM"]);
  });
});

describe("serverInputWriter", () => {
  /** A server stdin whose writes fail with EPIPE, as a pipe does once the server has gone. */
  function closedPipe(): { input: Writable; written: string[] } {
    const written: string[] = [];
    const input = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        written.push(chunk.toString());
        callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      },
    });
    return { input, written };
  }

  it("passes input through while the server reads it", () => {
    const written: string[] = [];
    const input = new Writable({ write(chunk: Buffer, _encoding, callback) { written.push(chunk.toString()); callback(); } });
    const write = proxyExit.serverInputWriter(input);
    write("a");
    write(Buffer.from("b"));
    expect(written).toEqual(["a", "b"]);
  });

  it("drops input instead of throwing once the server's input has failed with EPIPE", async () => {
    const { input, written } = closedPipe();
    const write = proxyExit.serverInputWriter(input);
    write("first");
    await new Promise((resolve) => setImmediate(resolve)); // the EPIPE error is emitted asynchronously
    expect(input.destroyed).toBe(true);
    expect(() => write("second")).not.toThrow();
    expect(written).toEqual(["first"]);
  });

  it("drops input after the server's input was ended", () => {
    const written: string[] = [];
    const input = new Writable({ write(chunk: Buffer, _encoding, callback) { written.push(chunk.toString()); callback(); } });
    const write = proxyExit.serverInputWriter(input);
    input.end();
    expect(() => write("late")).not.toThrow();
    expect(written).toEqual([]);
  });
});
