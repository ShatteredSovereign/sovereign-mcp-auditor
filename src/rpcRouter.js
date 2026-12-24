/**
 * rpcRouter.js — Sovereign MCP Auditor
 *
 * Classifies the JSON-RPC messages seen on the two halves of one MCP stdio
 * connection and pairs every response with the request it answers.
 */

"use strict";

/** Unanswered requests remembered per side before the oldest is forgotten. */
const MAX_PENDING = 10000;
/** Longest raw text forwarded to the extension per message. */
const MAX_RAW_CHARS = 64 * 1024;
const RADIX_BASE36 = 36;

function observeBatch(state, from, items) {
  for (const item of items) {
    if (isObject(item)) observeOne(state, from, item, safeStringify(item));
  }
}

function observeMessage(state, from, message, raw) {
  if (from !== "client" && from !== "server") return;
  if (Array.isArray(message)) {
    observeBatch(state, from, message);
    return;
  }
  if (isObject(message)) observeOne(state, from, message, raw);
}

function isResponsePayload(message) {
  return "result" in message || "error" in message;
}

function observeOne(state, from, message, raw) {
  const text = typeof raw === "string" ? clip(raw) : "";
  const key = idKey(message.id);
  if (typeof message.method === "string") {
    if (key !== null) startRequest(state, { from, key, message, text });
    else notify(state, from, message, text);
    return;
  }
  if (key === null || !isResponsePayload(message)) return;
  finish(state, { initiator: from === "client" ? "server" : "client", key, message, text });
}

function startRequest(state, req) {
  const table = state.pending[req.from];
  const entryId = state.newEntryId();
  table.delete(req.key);
  table.set(req.key, { entryId, method: req.message.method, startTime: state.now() });
  while (table.size > state.maxPending) table.delete(table.keys().next().value);
  state.emit({
    type: "request",
    initiator: req.from,
    entryId,
    server: state.server,
    method: req.message.method,
    params: req.message.params,
    requestRaw: req.text,
    timestamp: state.now(),
  });
}

function notify(state, from, message, text) {
  if (message.method === "notifications/cancelled") {
    const cancelled = idKey(isObject(message.params) ? message.params.requestId : undefined);
    if (cancelled !== null) state.pending[from].delete(cancelled);
  }
  state.emit({
    type: "notification",
    initiator: from,
    server: state.server,
    method: message.method,
    params: message.params,
    requestRaw: text,
    timestamp: state.now(),
  });
}

function finish(state, res) {
  const request = state.pending[res.initiator].get(res.key);
  if (!request) return;
  state.pending[res.initiator].delete(res.key);
  const failed = res.message.error !== undefined && res.message.error !== null;
  state.emit({
    type: "response",
    initiator: res.initiator,
    entryId: request.entryId,
    server: state.server,
    method: request.method,
    result: res.message.result,
    error: failed ? res.message.error : undefined,
    latencyMs: state.now() - request.startTime,
    responseRaw: res.text,
    timestamp: state.now(),
    status: failed ? "error" : "success",
  });
}

/**
 * @param {{
 *   server: string,
 *   emit: (message: object) => void,
 *   now?: () => number,
 *   newEntryId?: () => string,
 *   maxPending?: number,
 * }} options
 */
function createRpcRouter(options) {
  const state = {
    server: options.server,
    emit: options.emit,
    now: options.now ?? Date.now,
    newEntryId: options.newEntryId ?? defaultEntryId,
    maxPending: options.maxPending ?? MAX_PENDING,
    pending: { client: new Map(), server: new Map() },
  };
  return {
    observe: (from, message, raw) => observeMessage(state, from, message, raw),
    pendingCount: () => state.pending.client.size + state.pending.server.size,
  };
}

/** A map key that keeps JSON-RPC id types apart; null for "no usable id". */
function idKey(id) {
  if (typeof id === "string") return `s:${id}`;
  if (typeof id === "number" && Number.isFinite(id)) return `n:${id}`;
  return null;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clip(text) {
  return text.length > MAX_RAW_CHARS ? `${text.slice(0, MAX_RAW_CHARS)}… [truncated]` : text;
}

function safeStringify(value) {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function defaultEntryId() {
  return `mcp-${Date.now()}-${Math.random().toString(RADIX_BASE36).slice(2, 9)}`;
}

module.exports = { createRpcRouter, MAX_PENDING, MAX_RAW_CHARS };
