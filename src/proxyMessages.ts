/**
 * @file proxyMessages.ts
 * @description Typed, validated messages from the stdio proxy to the extension.
 *
 * The proxy writes one JSON object per line to a local socket. Nothing on that
 * socket is trusted: {@link parseProxyMessage} accepts only well-formed
 * messages and returns `null` for everything else.
 */

import { MAX_NESTING } from "./jsonc";
import { exceedsMaxNesting } from "./jsonNesting";

/**
 * Which side of the MCP connection started an exchange. Servers send their own
 * requests (`sampling/createMessage`, `roots/list`) and notifications
 * (`notifications/tools/list_changed`); a response carries the initiator of
 * the request it answers. Proxies older than 0.2 did not send this field and
 * only reported client-initiated traffic, so a missing value means "client".
 */
export type Initiator = "client" | "server";

/** A JSON-RPC response error as forwarded by the proxy. */
export interface ProxyRpcError {
  readonly code?: number;
  readonly message?: string;
}

/** A request one side sent to the other. */
export interface RequestMessage {
  readonly type: "request";
  readonly initiator: Initiator;
  readonly server: string;
  readonly entryId: string;
  readonly timestamp: number;
  readonly method: string;
  readonly params?: unknown;
  readonly requestRaw: string;
}

/** A notification, which has no response. */
export interface NotificationMessage {
  readonly type: "notification";
  readonly initiator: Initiator;
  readonly server: string;
  readonly timestamp: number;
  readonly method: string;
  readonly params?: unknown;
  readonly requestRaw: string;
}

/** The answer to an earlier request; `initiator` is the side that asked. */
export interface ResponseMessage {
  readonly type: "response";
  readonly initiator: Initiator;
  readonly server: string;
  readonly entryId: string;
  readonly status: "success" | "error";
  readonly latencyMs: number;
  readonly result?: unknown;
  readonly error?: ProxyRpcError;
  readonly responseRaw: string;
}

/** Sent once when the proxy has launched the real server. */
export interface ProxyStartedMessage {
  readonly type: "proxy-started";
  readonly server: string;
  /** Process id of the real MCP server, when the proxy could read it. */
  readonly childPid?: number;
}

/** The real server could not be started. */
export interface ServerErrorMessage {
  readonly type: "server-error";
  readonly server: string;
  readonly error: string;
}

/** Every message the proxy can send. */
export type ProxyMessage =
  | RequestMessage
  | NotificationMessage
  | ResponseMessage
  | ProxyStartedMessage
  | ServerErrorMessage;

type Fields = Record<string, unknown>;

const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function initiatorOf(fields: Fields): Initiator {
  return fields.initiator === "server" ? "server" : "client";
}

function serverName(fields: Fields): string {
  return isString(fields.server) && fields.server.length > 0 ? fields.server : "unknown";
}

function parseRequest(f: Fields): RequestMessage | null {
  if (!isString(f.entryId) || !isNumber(f.timestamp) || !isString(f.method)) return null;
  return {
    type: "request",
    initiator: initiatorOf(f),
    server: serverName(f),
    entryId: f.entryId,
    timestamp: f.timestamp,
    method: f.method,
    params: f.params,
    requestRaw: isString(f.requestRaw) ? f.requestRaw : "",
  };
}

function parseNotification(f: Fields): NotificationMessage | null {
  if (!isNumber(f.timestamp) || !isString(f.method)) return null;
  return {
    type: "notification",
    initiator: initiatorOf(f),
    server: serverName(f),
    timestamp: f.timestamp,
    method: f.method,
    params: f.params,
    requestRaw: isString(f.requestRaw) ? f.requestRaw : "",
  };
}

function parseError(value: unknown): ProxyRpcError | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const e = value as Fields;
  return {
    ...(isNumber(e.code) ? { code: e.code } : {}),
    ...(isString(e.message) ? { message: e.message } : {}),
  };
}

function parseResponse(f: Fields): ResponseMessage | null {
  if (!isString(f.entryId) || !isNumber(f.latencyMs)) return null;
  if (f.status !== "success" && f.status !== "error") return null;
  return {
    type: "response",
    initiator: initiatorOf(f),
    server: serverName(f),
    entryId: f.entryId,
    status: f.status,
    latencyMs: f.latencyMs,
    result: f.result,
    ...(() => { const err = parseError(f.error); return err !== undefined ? { error: err } : {}; })(),
    responseRaw: isString(f.responseRaw) ? f.responseRaw : "",
  };
}

function parseProxyStarted(f: Fields): ProxyStartedMessage {
  const pid = f.childPid;
  const valid = isNumber(pid) && Number.isInteger(pid) && pid > 0;
  return { type: "proxy-started", server: serverName(f), ...(valid ? { childPid: pid } : {}) };
}

function parseServerError(f: Fields): ServerErrorMessage {
  return { type: "server-error", server: serverName(f), error: isString(f.error) ? f.error : "unknown error" };
}

/**
 * Parse one line from the proxy socket.
 *
 * @returns the typed message, or `null` when the line is not valid JSON, not an
 *   object, has an unknown `type`, or is missing a required field
 */
export function parseProxyMessage(line: string): ProxyMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (exceedsMaxNesting(value, MAX_NESTING)) return null;
  const fields = value as Fields;

  return typeof fields.type === "string" ? dispatchProxyMessage(fields.type, fields) : null;
}

function dispatchProxyMessage(type: string, fields: Fields): ProxyMessage | null {
  switch (type) {
    case "request":
      return parseRequest(fields);
    case "notification":
      return parseNotification(fields);
    case "response":
      return parseResponse(fields);
    case "proxy-started":
      return parseProxyStarted(fields);
    case "server-error":
      return parseServerError(fields);
    default:
      return null;
  }
}
