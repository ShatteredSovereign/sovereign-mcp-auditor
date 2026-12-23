/**
 * ipcServer.ts — Sovereign MCP Auditor
 *
 * Local IPC server that receives NDJSON telemetry from spawned MCP proxy processes
 * and dispatches validated messages into the traffic log and UI callbacks.
 */

import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import { globalTrafficLog, TrafficLog } from "./trafficLog";
import { registerServerPid } from "./egressMonitor";
import { parseProxyMessage, type ProxyMessage } from "./proxyMessages";
import { ipcPathFor, isNamedPipe } from "./ipcPath";
import { createLineReader } from "./lineReader";

export interface IpcServerHandle {
  readonly socketPath: () => string;
  dispose(): void;
}

export interface ProxyDispatchCallbacks {
  readonly onProxyStarted: (server: string) => void;
  readonly onServerError: (server: string, error: string) => void;
  readonly onStatsChange: () => void;
}

/** Start the local IPC server that proxy child processes connect to. */
export function startIpcServer(onProxyMessage: (message: ProxyMessage) => void): IpcServerHandle {
  let socketPath = ipcPathFor({ platform: process.platform, pid: process.pid, tmpdir: os.tmpdir() });
  // Clean up any stale socket left by a crashed session (named pipes vanish with their process)
  if (!isNamedPipe(socketPath) && fs.existsSync(socketPath)) {
    try { fs.unlinkSync(socketPath); } catch { /* the listen below reports a real conflict */ }
  }

  const server = net.createServer((socket) => {
    const readLines = createLineReader((line) => {
      const message = parseProxyMessage(line);
      if (!message) return;
      // One bad message must not stop the rest of this chunk from being logged.
      try {
        onProxyMessage(message);
      } catch (err) {
        console.error("[sovereign-mcp-auditor] could not log a proxy message:", err);
      }
    });
    socket.on("data", readLines);
    socket.on("error", () => { /* Client disconnected unexpectedly */ });
  });

  server.listen(socketPath, () => { /* IPC server ready */ });
  server.on("error", (err) => {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      socketPath = ipcPathFor({ platform: process.platform, pid: process.pid, tmpdir: os.tmpdir() });
      server.listen(socketPath);
    }
  });

  return {
    socketPath: () => socketPath,
    dispose: () => {
      server.close();
      if (!isNamedPipe(socketPath)) {
        try { fs.unlinkSync(socketPath); } catch { /* already removed */ }
      }
    },
  };
}

/** Apply one validated proxy message to the traffic log and notify callbacks. */
export function dispatchProxyMessage(message: ProxyMessage, callbacks: ProxyDispatchCallbacks): void {
  switch (message.type) {
    case "request":
      globalTrafficLog.add({
        id: message.entryId,
        timestamp: message.timestamp,
        server: message.server,
        method: message.method,
        initiator: message.initiator,
        params: message.params,
        status: "pending",
        requestRaw: message.requestRaw,
      });
      break;

    case "notification":
      globalTrafficLog.add({
        id: TrafficLog.generateId(),
        timestamp: message.timestamp,
        server: message.server,
        method: message.method,
        initiator: message.initiator,
        params: message.params,
        status: "success",
        latencyMs: 0,
        requestRaw: message.requestRaw,
        responseRaw: "(notification — no response)",
      });
      break;

    case "response":
      handleResponse(message);
      break;

    case "proxy-started":
      if (message.childPid !== undefined) registerServerPid(message.server, message.childPid);
      callbacks.onProxyStarted(message.server);
      break;

    case "server-error":
      callbacks.onServerError(message.server, message.error);
      break;
  }

  callbacks.onStatsChange();
}

/** Complete a pending entry with the server's response. */
function handleResponse(message: Extract<ProxyMessage, { type: "response" }>): void {
  globalTrafficLog.update(message.entryId, {
    ...(message.result !== undefined ? { result: message.result } : {}),
    ...(message.error
      ? { error: { code: message.error.code ?? 0, message: message.error.message ?? "Unknown error" } }
      : {}),
    status: message.status,
    ...(message.latencyMs !== undefined ? { latencyMs: message.latencyMs } : {}),
    ...(message.responseRaw !== undefined ? { responseRaw: message.responseRaw } : {}),
  });
}
