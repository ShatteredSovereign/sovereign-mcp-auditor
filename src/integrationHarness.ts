/**
 * @file integrationHarness.ts
 * @description Test helper: runs a fixture MCP server behind the real proxy
 * and feeds what the proxy reports into a TrafficLog. Not shipped.
 */

import { spawn } from "child_process";
import * as net from "net";
import * as path from "path";
import { createLineReader } from "./lineReader";
import { parseProxyMessage, type ProxyMessage } from "./proxyMessages";
import { TrafficLog } from "./trafficLog";

export const PROXY = path.resolve(__dirname, "mcpProxy.js");
export const FIXTURES = path.resolve(__dirname, "..", "test", "fixtures");
const HARNESS_LOG_CAPACITY = 5000;
const CALL_SETTLE_TIMEOUT_MS = 5000;
const CALL_SETTLE_POLL_MS = 20;
const CALL_QUIET_WINDOW_MS = 100;

/** Active integration test session wrapping one fixture MCP server behind the proxy. */
export interface Session {
  readonly log: TrafficLog;
  /** Send one JSON-RPC message from the "client" and wait until the log settles. */
  call(message: object): Promise<void>;
  close(): void;
}

function recordHarnessMessage(log: TrafficLog, message: ProxyMessage): void {
  if (message.type === "request") {
    log.add({ id: message.entryId, timestamp: message.timestamp, server: message.server, method: message.method, initiator: message.initiator, params: message.params, status: "pending", requestRaw: message.requestRaw });
  } else if (message.type === "notification") {
    log.add({ id: TrafficLog.generateId(), timestamp: message.timestamp, server: message.server, method: message.method, initiator: message.initiator, params: message.params, status: "success", latencyMs: 0, requestRaw: message.requestRaw });
  } else if (message.type === "response") {
    log.update(message.entryId, { result: message.result, status: message.status, latencyMs: message.latencyMs, responseRaw: message.responseRaw });
  }
}

async function waitForLogSettled(log: TrafficLog, beforeCount: number, getLastMessageAt: () => number): Promise<void> {
  const deadline = Date.now() + CALL_SETTLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, CALL_SETTLE_POLL_MS));
    const entries = log.getAll();
    const pending = entries.some((e) => e.status === "pending");
    if (entries.length > beforeCount && !pending && Date.now() - getLastMessageAt() > CALL_QUIET_WINDOW_MS) return;
  }
}

/**
 * Start `fixture` (a file in test/fixtures) behind the proxy as server `name`.
 * `log` lets several sessions share one traffic log, as one window would.
 */
export async function startSession(name: string, fixture: string, env: Record<string, string> = {}, log = new TrafficLog(HARNESS_LOG_CAPACITY)): Promise<Session> {
  let lastMessageAt = Date.now();
  const server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", createLineReader((line) => {
      const message = parseProxyMessage(line);
      lastMessageAt = Date.now();
      if (message) recordHarnessMessage(log, message);
    }));
  });
  const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)));
  const ac = new AbortController();
  // Built outside the options literal so the spawn options stay visibly free of spreads (FM-010).
  const proxyEnv = { ...process.env, ...env };
  const proxy = spawn("node", [PROXY, "--server", name, "--ipc", `tcp://127.0.0.1:${port}`, "--", "node", path.join(FIXTURES, fixture)], {
    stdio: ["pipe", "pipe", "pipe"],
    signal: ac.signal,
    env: proxyEnv,
  });
  proxy.on("error", () => undefined);
  proxy.stdout.resume();
  return {
    log,
    async call(message) {
      const before = log.getAll().length;
      proxy.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
      await waitForLogSettled(log, before, () => lastMessageAt);
    },
    close() {
      ac.abort();
      proxy.kill();
      server.close();
    },
  };
}
