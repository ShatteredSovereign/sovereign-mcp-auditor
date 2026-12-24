/**
 * proxyExit.js — Sovereign MCP Auditor
 *
 * Decides when the proxy may exit after the real server has. Shipped next to
 * mcpProxy.js (plain JavaScript, Node built-ins only).
 *
 * A child's `exit` event can arrive before its stdout has been read to the
 * end, and writes to a pipe are asynchronous, so calling `process.exit` there
 * throws away the server's last output: still unread in the child's pipe, or
 * read but queued on the way to the AI tool. Instead the proxy waits for the
 * child's `close` event (its stdout and stderr have ended, so every chunk has
 * been handed to our own output streams) and then for those streams to flush.
 *
 * A grandchild that inherited the server's pipes, or an AI tool that stops
 * reading, could hold that wait open forever, so it is bounded: a fixed time
 * after the child exits, the proxy exits regardless.
 *
 * The proxy can also be the one told to go first. An AI tool that stops a
 * server sends the process it launched (this proxy) SIGTERM, SIGINT or SIGHUP,
 * or simply hangs up its end of the pipes. Either way the real server must
 * stop too, or it is left running with nobody attached: the signal is passed
 * on (forwardSignals), and a hang-up ends the server's input and, if it keeps
 * running, stops it (onClientHangup). The proxy then exits through
 * exitAfterChild with the server's code, as for any other server exit.
 *
 * The server can also go first while the AI tool is still sending: writes to
 * its closed input are dropped instead of crashing the proxy
 * (serverInputWriter).
 */

"use strict";

const os = require("os");
const POSIX_SIGNAL_EXIT_BASE = 128;

/** How long after the server exits its output may take to drain before the proxy exits anyway. */
const DRAIN_TIMEOUT_MS = 5000;

/**
 * The proxy's exit code for a server that ended with `code` or was killed by
 * `signal`: the server's own code, or 128 + the signal number as a shell
 * reports it, so a crash is not reported as success.
 *
 * @param {number | null} code
 * @param {string | null} signal
 * @param {Record<string, number>} [signals] signal numbers by name (for tests)
 * @returns {number}
 */
function exitCodeFor(code, signal, signals = os.constants.signals) {
  if (typeof code === "number") return code;
  const number = signal ? signals[signal] : undefined;
  return typeof number === "number" ? POSIX_SIGNAL_EXIT_BASE + number : 1;
}

/**
 * Resolve once everything already written to `stream` has been handed to the
 * operating system. Writes complete in order, so an empty write's callback
 * runs after the ones before it. A stream that is gone, or fails, has nothing
 * left to flush.
 *
 * @param {NodeJS.WritableStream & { destroyed?: boolean, writableEnded?: boolean }} stream
 * @returns {Promise<void>}
 */
function flushed(stream) {
  return new Promise((resolve) => {
    if (stream.destroyed || stream.writableEnded) {
      resolve();
      return;
    }
    try {
      stream.write("", () => resolve());
    } catch {
      resolve();
    }
  });
}

/**
 * Call `exit` once, with the server's exit code, after the server has exited,
 * its output streams have closed and `outputs` have flushed, or `timeoutMs`
 * after it exited, whichever comes first.
 *
 * @param {import("events").EventEmitter} child the spawned server
 * @param {object} options
 * @param {Array<NodeJS.WritableStream>} options.outputs streams the server's output is copied to
 * @param {(code: number) => void} options.exit
 * @param {number} [options.timeoutMs]
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
 * @param {(timer: unknown) => void} [options.clearTimer]
 */
function exitAfterChild(child, { outputs, exit, timeoutMs = DRAIN_TIMEOUT_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let code = 1;
  let timer;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimer(timer);
    exit(code);
  };
  child.once("exit", (exitCode, signal) => {
    code = exitCodeFor(exitCode, signal);
    timer = setTimer(finish, timeoutMs);
  });
  // `close` always follows `exit`; its code is the same.
  child.once("close", (exitCode, signal) => {
    code = exitCodeFor(exitCode, signal);
    void Promise.all(outputs.map(flushed)).then(finish, finish);
  });
}

/** Signals an AI tool uses to stop a server it launched. Each is passed on to the real server. */
const FORWARDED_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

/**
 * A function that stops the server: it sends `signal` once, then SIGKILL if
 * the server is still running `timeoutMs` later. Calls after the first, or
 * after the server has exited, do nothing.
 *
 * @param {import("events").EventEmitter & { kill: (signal: string) => boolean }} child
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
 * @param {(timer: unknown) => void} [options.clearTimer]
 * @returns {(signal: string) => void}
 */
function childStopper(child, { timeoutMs = DRAIN_TIMEOUT_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let exited = false;
  let stopping = false;
  let timer;
  const kill = (signal) => {
    try {
      child.kill(signal);
    } catch {
      // The server is already gone; there is nothing left to stop.
    }
  };
  child.once("exit", () => {
    exited = true;
    clearTimer(timer);
  });
  return (signal) => {
    if (exited || stopping) return;
    stopping = true;
    kill(signal);
    timer = setTimer(() => {
      if (!exited) kill("SIGKILL");
    }, timeoutMs);
  };
}

/**
 * Pass each termination signal `target` (the proxy's process) receives on to
 * the server through `stop`. Listening also keeps Node from exiting at once,
 * so the proxy leaves through exitAfterChild once the server has.
 *
 * @param {{ on: (signal: string, listener: () => void) => unknown }} target
 * @param {(signal: string) => void} stop from {@link childStopper}
 * @param {readonly string[]} [signals]
 */
function forwardSignals(target, stop, signals = FORWARDED_SIGNALS) {
  for (const signal of signals) {
    try {
      target.on(signal, () => stop(signal));
    } catch {
      // This platform cannot listen for the signal (Windows has no SIGTERM handler); nothing to forward.
    }
  }
}

/**
 * Treat a write error on `output` (EPIPE: the AI tool hung up) as the end of
 * the session instead of letting it crash the proxy. The first error ends the
 * server's input, as if the AI tool had closed it, and stops the server if it
 * is still running `timeoutMs` later. Returns whether the AI tool has gone, so
 * the caller stops writing to it.
 *
 * @param {import("events").EventEmitter} output the proxy's stdout
 * @param {object} options
 * @param {{ stdin: { end: () => void } | null }} options.child
 * @param {(signal: string) => void} options.stop from {@link childStopper}
 * @param {number} [options.timeoutMs]
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
 * @returns {() => boolean}
 */
function onClientHangup(output, { child, stop, timeoutMs = DRAIN_TIMEOUT_MS, setTimer = setTimeout }) {
  let gone = false;
  output.on("error", () => {
    if (gone) return;
    gone = true;
    try {
      child.stdin?.end();
    } catch {
      // The server's input is already closed.
    }
    setTimer(() => stop("SIGTERM"), timeoutMs);
  });
  return () => gone;
}

/**
 * A function that copies the AI tool's input to the server's stdin. The
 * server can exit, or close its input, while the AI tool is still sending; the
 * next write then fails with EPIPE (or ERR_STREAM_DESTROYED), and an unhandled
 * error there used to crash the proxy with exit code 1 instead of the server's
 * code. That is the end of the session, not a fault: the rest of the input is
 * dropped, and the proxy leaves through exitAfterChild with the server's code.
 *
 * @param {import("stream").Writable} input the server's stdin
 * @returns {(chunk: Buffer | string) => void}
 */
function serverInputWriter(input) {
  input.on("error", () => {
    // The server stopped reading (it exited or closed its input); exitAfterChild reports how it ended.
  });
  return (chunk) => {
    if (input.destroyed || input.writableEnded) return;
    input.write(chunk);
  };
}

module.exports = { exitAfterChild, exitCodeFor, childStopper, forwardSignals, onClientHangup, serverInputWriter, DRAIN_TIMEOUT_MS, FORWARDED_SIGNALS };
