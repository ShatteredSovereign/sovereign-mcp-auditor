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
 */

"use strict";

const os = require("os");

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
  return typeof number === "number" ? 128 + number : 1;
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
    Promise.all(outputs.map(flushed)).then(finish);
  });
}

module.exports = { exitAfterChild, exitCodeFor, DRAIN_TIMEOUT_MS };
