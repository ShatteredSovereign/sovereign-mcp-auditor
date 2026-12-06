/**
 * @file integrationHarness.ts
 * @description Test helper: runs a fixture MCP server behind the real proxy
 * and feeds what the proxy reports into a TrafficLog, the way the extension
 * does, so integrity features can be play-tested end to end. Not shipped.
 */

import { spawn } from "child_process";
import * as net from "net";
import * as path from "path";
import { createLineReader } from "./lineReader";
import { parseProxyMessage } from "./proxyMessages";
import { TrafficLog } from "./trafficLog";

export const PROXY = path.resolve(__dirname, "mcpProxy.js");
export const FIXTURES = path.resolve(__dirname, "..", "test", "fixtures");

export interface Session {
  readonly log: TrafficLog;
  /** Send one JSON-RPC message from the "client" and wait until the log settles. */
  call(message: object): Promise<void>;
  close(): void;
}

/**
 * Start `fixture` (a file in test/fixtures) behind the proxy as server `name`.
 * `log` lets several sessions share one traffic log, as one window would.
 */
export async function startSession(name: string, fixture: string, env: Record<string, string> = {}, log = new TrafficLog(5000)): Promise<Session> {
  let lastMessageAt = Date.now();
  const server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on(
      "data",
      createLineReader((line) => {
        const message = parseProxyMessage(line);
        lastMessageAt = Date.now();
        if (!message) return;
        if (message.type === "request") {
          log.add({ id: message.entryId, timestamp: message.timestamp, server: message.server, method: message.method, initiator: message.initiator, params: message.params, status: "pending", requestRaw: message.requestRaw });
        } else if (message.type === "notification") {
          log.add({ id: TrafficLog.generateId(), timestamp: message.timestamp, server: message.server, method: message.method, initiator: message.initiator, params: message.params, status: "success", latencyMs: 0, requestRaw: message.requestRaw });
        } else if (message.type === "response") {
          log.update(message.entryId, { result: message.result, status: message.status, latencyMs: message.latencyMs, responseRaw: message.responseRaw });
        }
      })
    );
  });
  const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)));
  const proxy = spawn("node", [PROXY, "--server", name, "--ipc", `tcp://127.0.0.1:${port}`, "--", "node", path.join(FIXTURES, fixture)], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  proxy.stdout.resume();
  return {
    log,
    async call(message) {
      const before = log.getAll().length;
      proxy.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
      const deadline = Date.now() + 5000;
      // Settled: something new was logged and nothing has arrived for 100 ms.
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
        const pending = log.getAll().some((e) => e.status === "pending");
        if (log.getAll().length > before && !pending && Date.now() - lastMessageAt > 100) return;
      }
    },
    close() {
      proxy.kill();
      server.close();
    },
  };
}
