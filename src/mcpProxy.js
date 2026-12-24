#!/usr/bin/env node
/**
 * mcpProxy.js — Sovereign MCP Auditor
 *
 * Transparent stdio proxy that sits between an AI tool and an MCP server.
 * Logs every JSON-RPC message without affecting the protocol.
 */

"use strict";

const { spawn } = require("child_process");
const net = require("net");
const { resolveSpawn } = require("./proxySpawn");
const { parseProxyArgs } = require("./proxyArgs");
const { JsonRpcObserver } = require("./jsonRpcFraming");
const { createRpcRouter } = require("./rpcRouter");
const { exitAfterChild, childStopper, forwardSignals, onClientHangup, serverInputWriter } = require("./proxyExit");

const IPC_RECONNECT_MS = 2000;
const HEARTBEAT_INTERVAL_MS = 10000;
const MAX_IPC_BACKLOG_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_IPC_MESSAGES = 100;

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

function openIpcSocket(ipcPath) {
  const tcpMatch = ipcPath.match(/^tcp:\/\/([^:]+):(\d+)$/);
  return tcpMatch
    ? net.createConnection({ host: tcpMatch[1], port: parseInt(tcpMatch[2], 10) })
    : net.createConnection(ipcPath);
}

function scheduleIpcReconnect(state) {
  if (state.closed || state.reconnectTimer) return;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connectIpcState(state);
  }, IPC_RECONNECT_MS);
  state.reconnectTimer.unref();
}

function sendIpcMessage(state, message) {
  if (state.socket && !state.socket.destroyed) {
    if (state.socket.writableLength > MAX_IPC_BACKLOG_BYTES) return;
    try {
      state.socket.write(serializeForLog(message) + "\n");
      return;
    } catch {
      state.socket = null;
    }
  }
  if (state.pending.length < MAX_PENDING_IPC_MESSAGES) state.pending.push(message);
}

function connectIpcState(state) {
  if (!state.ipcPath || state.closed) return;
  const socket = openIpcSocket(state.ipcPath);
  socket.on("connect", () => {
    state.socket = socket;
    while (state.pending.length > 0) sendIpcMessage(state, state.pending.shift());
  });
  const reset = () => { state.socket = null; scheduleIpcReconnect(state); };
  socket.on("error", reset);
  socket.on("close", reset);
}

function closeIpcState(state) {
  state.closed = true;
  if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
  if (state.socket) { state.socket.destroy(); state.socket = null; }
}

function createIpcClient(ipcPath) {
  const state = { ipcPath, socket: null, reconnectTimer: null, pending: [], closed: false };
  connectIpcState(state);
  return {
    send: (message) => sendIpcMessage(state, message),
    close: () => closeIpcState(state),
  };
}

function createDirectionObserver(router, from) {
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

function shutdownResources(ipc, heartbeatTimer, child, code) {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  ipc.close();
  process.stdin.destroy();
  if (child) {
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (typeof child.unref === "function") child.unref();
  }
  process.exitCode = code;
}

function wireProxyStreams(child, router) {
  const stopServer = childStopper(child);
  forwardSignals(process, stopServer);
  const clientGone = onClientHangup(process.stdout, { child, stop: stopServer });
  process.stderr.on("error", () => {});
  child.stderr.on("data", (data) => { process.stderr.write(data); });

  const observeClient = createDirectionObserver(router, "client");
  const observeServer = createDirectionObserver(router, "server");
  const writeToServer = serverInputWriter(child.stdin);

  process.stdin.on("data", (chunk) => { writeToServer(chunk); observeClient(chunk); });
  child.stdout.on("data", (chunk) => { if (!clientGone()) process.stdout.write(chunk); observeServer(chunk); });
  process.stdin.on("end", () => { child.stdin.end(); });
}

function runProxy() {
  const parsedArgs = parseProxyArgs(process.argv.slice(2));
  if (!parsedArgs.ok) {
    process.stderr.write(`[sovereign-mcp-auditor] ERROR: ${parsedArgs.error}\n`);
    process.exitCode = 1;
    return;
  }
  const serverName = parsedArgs.server || "unknown";
  const ipc = createIpcClient(parsedArgs.ipc);
  const launch = resolveSpawn(parsedArgs.command, parsedArgs.args);
  const spawnAbort = new AbortController();
  const child = spawn(launch.file, launch.args, {
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
    signal: spawnAbort.signal,
    windowsVerbatimArguments: launch.windowsVerbatimArguments,
    windowsHide: true,
  });

  const router = createRpcRouter({ server: serverName, emit: ipc.send });
  const heartbeatTimer = setInterval(() => {
    ipc.send({ type: "heartbeat", server: serverName, pendingCount: router.pendingCount(), timestamp: Date.now() });
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  const shutdown = (code) => shutdownResources(ipc, heartbeatTimer, child, code);
  child.on("error", (err) => {
    process.stderr.write(`[sovereign-mcp-auditor] Failed to start ${parsedArgs.command}: ${err.message}\n`);
    ipc.send({ type: "server-error", server: serverName, error: err.message, timestamp: Date.now() });
    shutdown(1);
  });
  child.on("exit", (code) => {
    ipc.send({ type: "server-exit", server: serverName, code, timestamp: Date.now() });
  });
  exitAfterChild(child, { outputs: [process.stdout, process.stderr], exit: shutdown });
  wireProxyStreams(child, router);

  ipc.send({ type: "proxy-started", server: serverName, target: parsedArgs.command, args: parsedArgs.args, childPid: child.pid, timestamp: Date.now() });
  process.stderr.write(`[sovereign-mcp-auditor] Proxy started for ${serverName} (${parsedArgs.command})\n`);
}

runProxy();
