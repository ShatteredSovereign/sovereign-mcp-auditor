/**
 * rpcRouter.js — Sovereign MCP Auditor
 *
 * Classifies the JSON-RPC messages seen on the two halves of one MCP stdio
 * connection and pairs every response with the request it answers.
 *
 * Why this exists: MCP is bidirectional. Besides answering the client, a
 * server can send its own requests (`sampling/createMessage`,
 * `elicitation/create`, `roots/list`) and notifications
 * (`notifications/tools/list_changed`). Each side numbers its requests
 * independently, so a client request and a server request routinely share an
 * id. Up to 0.1.3 the proxy matched any server message carrying an id against
 * the client's pending requests, so a server request with a colliding id was
 * logged as the "response" and the real response was lost.
 *
 * Contract:
 * - `observe(from, message, raw)` accepts anything (objects, batches, junk)
 *   and never throws. `from` is the side that sent the message.
 * - A message with a string `method` and an id is a request; with no id it is
 *   a notification. A message with `result` or `error` and no `method` is a
 *   response to a request the *other* side started. Ids are compared by type
 *   and value (`1` and `"1"` are different ids, as in JSON-RPC).
 * - Every emitted message names its `initiator`: the side that started the
 *   exchange (for a response, the side whose request it answers).
 * - Pending requests are bounded per side. A request that never gets an answer
 *   (or whose answer was too large to log) is eventually forgotten; a
 *   `notifications/cancelled` forgets it immediately.
 * - `raw` is kept only as a display fallback and is cut at MAX_RAW_CHARS; the
 *   parsed `params`/`result` are authoritative.
 */

"use strict";

/** Unanswered requests remembered per side before the oldest is forgotten. */
const MAX_PENDING = 10000;
/** Longest raw text forwarded to the extension per message. */
const MAX_RAW_CHARS = 64 * 1024;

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
  const { server, emit } = options;
  const now = options.now ?? Date.now;
  const newEntryId = options.newEntryId ?? defaultEntryId;
  const maxPending = options.maxPending ?? MAX_PENDING;
  /** Requests awaiting an answer, by the side that sent them, keyed by {@link idKey}. */
  const pending = { client: new Map(), server: new Map() };

  function observe(from, message, raw) {
    if (from !== "client" && from !== "server") return;
    if (Array.isArray(message)) {
      // JSON-RPC batch (allowed by MCP 2025-03-26): each element on its own.
      // Only one level: an array inside a batch is not a message, and
      // recursing into it would let a deeply nested array exhaust the stack.
      for (const item of message) if (isObject(item)) observeOne(from, item, safeStringify(item));
      return;
    }
    if (isObject(message)) observeOne(from, message, raw);
  }

  function observeOne(from, message, raw) {
    const text = typeof raw === "string" ? clip(raw) : "";
    const key = idKey(message.id);

    if (typeof message.method === "string") {
      if (key !== null) startRequest(from, key, message, text);
      else notify(from, message, text);
      return;
    }
    if (key !== null && ("result" in message || "error" in message)) {
      finish(from === "client" ? "server" : "client", key, message, text);
    }
  }

  function startRequest(from, key, message, text) {
    const table = pending[from];
    const entryId = newEntryId();
    table.delete(key); // a reused id replaces the old request and moves to the newest slot
    table.set(key, { entryId, method: message.method, startTime: now() });
    while (table.size > maxPending) table.delete(table.keys().next().value);
    emit({
      type: "request",
      initiator: from,
      entryId,
      server,
      method: message.method,
      params: message.params,
      requestRaw: text,
      timestamp: now(),
    });
  }

  function notify(from, message, text) {
    if (message.method === "notifications/cancelled") {
      // The sender is cancelling one of its own requests; no answer is owed.
      const cancelled = idKey(isObject(message.params) ? message.params.requestId : undefined);
      if (cancelled !== null) pending[from].delete(cancelled);
    }
    emit({
      type: "notification",
      initiator: from,
      server,
      method: message.method,
      params: message.params,
      requestRaw: text,
      timestamp: now(),
    });
  }

  function finish(initiator, key, message, text) {
    const request = pending[initiator].get(key);
    if (!request) return; // unknown, forgotten or cancelled request: nothing to pair it with
    pending[initiator].delete(key);
    const failed = message.error !== undefined && message.error !== null;
    emit({
      type: "response",
      initiator,
      entryId: request.entryId,
      server,
      method: request.method,
      result: message.result,
      error: failed ? message.error : undefined,
      latencyMs: now() - request.startTime,
      responseRaw: text,
      timestamp: now(),
      status: failed ? "error" : "success",
    });
  }

  return {
    observe,
    /** Requests from either side still waiting for an answer. */
    pendingCount: () => pending.client.size + pending.server.size,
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
  return `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

module.exports = { createRpcRouter, MAX_PENDING, MAX_RAW_CHARS };
