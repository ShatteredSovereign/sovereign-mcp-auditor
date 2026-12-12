#!/usr/bin/env node
/**
 * mcpProxy.js — Sovereign MCP Auditor
 *
 * Transparent stdio proxy that sits between an AI tool and an MCP server.
 * Logs every JSON-RPC message without affecting the protocol.
 *
 * Usage:
 *   node mcpProxy.js --server <name> --ipc <socket-path> -- <command> [args...]
 *
 * (The 0.1.x form `--target <command> --args <json-array>` is still accepted;
 * see proxyArgs.js.)
 *
 * Architecture:
 *   AI Tool (stdio) <──> [this process] <──> Real MCP Server (child stdio)
 *                              │
 *                              └──> IPC socket ──> Extension host ──> Traffic log
 */

"use strict";

const { spawn } = require("child_process");
const net = require("net");
const { resolveSpawn } = require("./proxySpawn");
const { parseProxyArgs } = require("./proxyArgs");
const { JsonRpcObserver } = require("./jsonRpcFraming");
const { createRpcRouter } = require("./rpcRouter");
const { exitAfterChild, childStopper, forwardSignals, onClientHangup, serverInputWriter } = require("./proxyExit");

// ── Parse args ───────────────────────────────────────────────────────────────

const parsedArgs = parseProxyArgs(process.argv.slice(2));
if (!parsedArgs.ok) {
  process.stderr.write(`[sovereign-mcp-auditor] ERROR: ${parsedArgs.error}\n`);
  process.exit(1);
}

const SERVER_NAME = parsedArgs.server || "unknown";
const TARGET_CMD = parsedArgs.command;
const TARGET_ARGS = parsedArgs.args;
const IPC_PATH = parsedArgs.ipc;

// ── IPC connection to extension host ─────────────────────────────────────────

let ipcSocket = null;
let ipcReconnectTimer = null;
const pendingMessages = [];

function connectIpc() {
  if (!IPC_PATH) return;

  // Support both Unix sockets and TCP (tcp://host:port)
  const tcpMatch = IPC_PATH.match(/^tcp:\/\/([^:]+):(\d+)$/);
  const socket = tcpMatch
    ? net.createConnection({ host: tcpMatch[1], port: parseInt(tcpMatch[2], 10) })
    : net.createConnection(IPC_PATH);

  socket.on("connect", () => {
    ipcSocket = socket;
    // Drain pending messages
    while (pendingMessages.length > 0) {
      const msg = pendingMessages.shift();
      sendToExtension(msg);
    }
  });

  socket.on("error", () => {
    ipcSocket = null;
    scheduleReconnect();
  });

  socket.on("close", () => {
    ipcSocket = null;
    scheduleReconnect();
  });
}

function scheduleReconnect() {
  if (ipcReconnectTimer) return;
  ipcReconnectTimer = setTimeout(() => {
    ipcReconnectTimer = null;
    connectIpc();
  }, 2000);
}

/**
 * Bytes allowed to wait in the socket for a slow extension host. Past this,
 * log messages are dropped rather than buffered without limit: the log is
 * best-effort, the MCP connection is not.
 */
const MAX_IPC_BACKLOG_BYTES = 16 * 1024 * 1024;

/**
 * JSON for the log socket. `JSON.stringify` is recursive and throws on a value
 * nested about 10,000 levels deep, which a hostile server can send on purpose.
 * Such a payload is replaced by a note (its clipped raw text is still sent), so
 * one message cannot switch logging off for everything after it.
 */
function serializeForLog(message) {
  try {
    return JSON.stringify(message);
  } catch {
    const note = "<not logged: nested too deeply to serialize>";
    const { params, result, error, ...rest } = message;
    return JSON.stringify({
      ...rest,
      ...(params !== undefined && { params: note }),
      ...(result !== undefined && { result: note }),
      ...(error !== undefined && { error: { message: note } }),
    });
  }
}

function sendToExtension(message) {
  if (ipcSocket && !ipcSocket.destroyed) {
    if (ipcSocket.writableLength > MAX_IPC_BACKLOG_BYTES) return;
    try {
      ipcSocket.write(serializeForLog(message) + "\n");
      return;
    } catch {
      ipcSocket = null;
    }
  }
  // Queue if not connected (up to 100 messages)
  if (pendingMessages.length < 100) {
    pendingMessages.push(message);
  }
}

connectIpc();

// ── Spawn the real MCP server ─────────────────────────────────────────────────

// On Windows, `.cmd` shims such as npx.cmd run through cmd.exe (see proxySpawn.js).
const launch = resolveSpawn(TARGET_CMD, TARGET_ARGS);
const child = spawn(launch.file, launch.args, {
  stdio: ["pipe", "pipe", "pipe"],
  env: process.env,
  windowsVerbatimArguments: launch.windowsVerbatimArguments,
  windowsHide: true,
});

child.on("error", (err) => {
  process.stderr.write(`[sovereign-mcp-auditor] Failed to start ${TARGET_CMD}: ${err.message}\n`);
  sendToExtension({
    type: "server-error",
    server: SERVER_NAME,
    error: err.message,
    timestamp: Date.now(),
  });
  process.exit(1);
});

child.on("exit", (code) => {
  sendToExtension({
    type: "server-exit",
    server: SERVER_NAME,
    code,
    timestamp: Date.now(),
  });
});

// Exit only once the server's last output has reached the AI tool (proxyExit.js).
exitAfterChild(child, { outputs: [process.stdout, process.stderr], exit: (code) => process.exit(code) });

// Stopping the proxy stops the server: a termination signal is passed on, and
// an AI tool that hangs up ends the session instead of crashing the proxy with
// EPIPE and leaving the server running (proxyExit.js).
const stopServer = childStopper(child);
forwardSignals(process, stopServer);
const clientGone = onClientHangup(process.stdout, { child, stop: stopServer });
process.stderr.on("error", () => {
  // stderr carries diagnostics only; an AI tool that closed it must not take the session down.
});

// Forward child stderr to our stderr (keeps it visible without intercepting)
child.stderr.on("data", (data) => {
  process.stderr.write(data);
});

// ── Observe a copy of the traffic ─────────────────────────────────────────────
// Each chunk is forwarded first and observed second, so logging can never
// alter, delay or drop what either side receives. jsonRpcFraming.js splits the
// copy into messages; rpcRouter.js works out who started each exchange and
// pairs responses with requests in both directions.

const router = createRpcRouter({ server: SERVER_NAME, emit: sendToExtension });

/**
 * Observer for one direction. A bug in logging must not take the MCP
 * connection down with it, so the first exception turns logging off for that
 * direction and is reported once; forwarding carries on.
 */
function observerFor(from) {
  const observer = new JsonRpcObserver((message, raw) => router.observe(from, message, raw));
  let broken = false;
  return (chunk) => {
    if (broken) return;
    try {
      observer.feed(chunk);
    } catch (err) {
      broken = true;
      process.stderr.write(`[sovereign-mcp-auditor] Logging stopped for ${from} messages: ${err && err.message}\n`);
    }
  };
}

const observeClient = observerFor("client");
const observeServer = observerFor("server");

// A server that exits while the AI tool is still sending must not crash the proxy (proxyExit.js).
const writeToServer = serverInputWriter(child.stdin);

process.stdin.on("data", (chunk) => {
  writeToServer(chunk);
  observeClient(chunk);
});

child.stdout.on("data", (chunk) => {
  if (!clientGone()) process.stdout.write(chunk);
  observeServer(chunk);
});

// Handle stdin close (AI disconnected)
process.stdin.on("end", () => {
  child.stdin.end();
});

// ── Heartbeat — let extension know we're alive ─────────────────────────────────

setInterval(() => {
  sendToExtension({
    type: "heartbeat",
    server: SERVER_NAME,
    pendingCount: router.pendingCount(),
    timestamp: Date.now(),
  });
}, 10000);

// ── Startup signal ────────────────────────────────────────────────────────────

// childPid lets the extension's egress monitor watch the real server process,
// which is the one that opens network connections (not this proxy).
sendToExtension({
  type: "proxy-started",
  server: SERVER_NAME,
  target: TARGET_CMD,
  args: TARGET_ARGS,
  childPid: child.pid,
  timestamp: Date.now(),
});

process.stderr.write(`[sovereign-mcp-auditor] Proxy started for ${SERVER_NAME} (${TARGET_CMD})\n`);
