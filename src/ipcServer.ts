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

/** Handle to a running local IPC server receiving proxy events. */
export interface IpcServerHandle {
  readonly socketPath: () => string;
  dispose(): void;
}

/** Extension-host callbacks invoked as proxy events arrive over IPC. */
export interface ProxyDispatchCallbacks {
  readonly onProxyStarted: (server: string) => void;
  readonly onServerError: (server: string, error: string) => void;
  readonly onStatsChange: () => void;
}

/** Start the local IPC server that proxy child processes connect to. */
function unlinkSocketQuietly(socketPath: string): void {
  if (isNamedPipe(socketPath) || !fs.existsSync(socketPath)) return;
  try { fs.unlinkSync(socketPath); } catch { /* ignore */ }
}

function attachIpcSocket(socket: net.Socket, onProxyMessage: (message: ProxyMessage) => void, onError?: (err: unknown) => void): void {
  const readLines = createLineReader((line) => {
    const message = parseProxyMessage(line);
    if (!message) return;
    try {
      onProxyMessage(message);
    } catch (err) {
      onError?.(err);
    }
  });
  socket.on("data", readLines);
  socket.on("error", () => undefined);
}

/** Start the local IPC server that proxy child processes connect to. */
export function startIpcServer(onProxyMessage: (message: ProxyMessage) => void, onError?: (err: unknown) => void): IpcServerHandle {
  let socketPath = ipcPathFor({ platform: process.platform, pid: process.pid, tmpdir: os.tmpdir() });
  unlinkSocketQuietly(socketPath);
  const server = net.createServer((socket) => attachIpcSocket(socket, onProxyMessage, onError));
  server.listen(socketPath, () => undefined);
  server.on("error", (err) => {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") return;
    socketPath = ipcPathFor({ platform: process.platform, pid: process.pid, tmpdir: os.tmpdir() });
    server.listen(socketPath);
  });
  return {
    socketPath: () => socketPath,
    dispose: () => {
      server.close();
      unlinkSocketQuietly(socketPath);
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
