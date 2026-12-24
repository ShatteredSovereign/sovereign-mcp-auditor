/**
 * @file auditLogRecord.ts
 * @description Secret-safe record construction and field sanitization for the
 * persistent MCP JSONL audit trail.
 */

import { scanArguments } from "./argumentScan";
import { redactText } from "./feedback";
import type { CallStatus, McpTrafficEntry } from "./trafficLog";

export const AUDIT_SCHEMA_VERSION = 1 as const;
const MAX_NAME_LENGTH = 200;
const MAX_ARG_KEYS = 32;
const MAX_ARG_KEY_LENGTH = 80;
const MAX_WARNING_LENGTH = 120;
const MAX_ERROR_MESSAGE_INPUT = 2000;
const MAX_ERROR_MESSAGE_LENGTH = 200;

// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const UNSAFE_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** One persisted JSONL audit record for a completed MCP call. */
export interface AuditLogRecord {
  readonly schemaVersion: typeof AUDIT_SCHEMA_VERSION;
  readonly timestamp: string;
  readonly entryId: string;
  readonly server: string;
  readonly method: string;
  readonly tool: string | null;
  readonly initiator: "client" | "server";
  readonly status: CallStatus;
  readonly latencyMs: number | null;
  readonly argKeys: readonly string[];
  readonly errorCode?: number;
  readonly errorMessage?: string;
  readonly warnings: readonly string[];
}

/** Sanitize untrusted single-line metadata and report whether unsafe characters were stripped. */
export function sanitizeField(value: string, maxLen = MAX_NAME_LENGTH): { text: string; hadUnsafe: boolean } {
  const bounded = value.length > maxLen * 2 ? value.slice(0, maxLen * 2) : value;
  const cleaned = bounded.replace(UNSAFE_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  const hadUnsafe = cleaned !== bounded.replace(/\s+/g, " ").trim() || /[\r\n]/.test(bounded);
  const text = cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
  return { text, hadUnsafe };
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function extractArgKeys(params: unknown): string[] {
  const args = asPlainObject(asPlainObject(params)?.arguments);
  if (!args) return [];
  const out: string[] = [];
  for (const key of Object.keys(args)) {
    if (out.length >= MAX_ARG_KEYS) break;
    const clean = sanitizeField(key, MAX_ARG_KEY_LENGTH).text;
    if (clean.length > 0) out.push(clean);
  }
  return out;
}

function extractToolName(method: string, params: unknown): { tool: string | null; hadUnsafe: boolean } {
  if (method !== "tools/call") return { tool: null, hadUnsafe: false };
  const raw = asPlainObject(params)?.name;
  if (typeof raw !== "string" || raw.trim().length === 0) return { tool: null, hadUnsafe: false };
  const { text, hadUnsafe } = sanitizeField(raw, MAX_NAME_LENGTH);
  return { tool: text.length > 0 ? text : null, hadUnsafe };
}

function scrubErrorMessage(raw: string): string {
  const truncated = raw.length > MAX_ERROR_MESSAGE_INPUT ? raw.slice(0, MAX_ERROR_MESSAGE_INPUT) : raw;
  const redacted = redactText(truncated);
  const remaining = scanArguments(redacted);
  const safeText = remaining.length > 0 ? "[REDACTED: error message contained credential-like text]" : redacted;
  return sanitizeField(safeText, MAX_ERROR_MESSAGE_LENGTH).text;
}

function collectWarnings(entry: McpTrafficEntry, hadUnsafe: boolean, extraWarnings: readonly string[]): string[] {
  const warningSet = new Set<string>();
  if (hadUnsafe) warningSet.add("control-chars-sanitized");
  const args = entry.method === "tools/call" ? asPlainObject(entry.params)?.arguments : undefined;
  if (args !== undefined) {
    for (const finding of scanArguments(args)) warningSet.add(`credential-in-arguments:${finding.kind}`);
  }
  for (const w of extraWarnings) {
    const clean = sanitizeField(w, MAX_WARNING_LENGTH).text;
    if (clean.length > 0) warningSet.add(clean);
  }
  return [...warningSet];
}

function errorFields(error: McpTrafficEntry["error"]): { errorCode?: number; errorMessage?: string } {
  if (!error) return {};
  const errorCode = Number.isFinite(error.code) ? error.code : 0;
  const hasMessage = typeof error.message === "string" && error.message.length > 0;
  return hasMessage ? { errorCode, errorMessage: scrubErrorMessage(error.message) } : { errorCode };
}

function normalizeLatency(latencyMs: number | undefined): number | null {
  return latencyMs !== undefined && Number.isFinite(latencyMs) && latencyMs >= 0 ? Math.round(latencyMs) : null;
}

/** Build a secret-safe {@link AuditLogRecord} from a traffic entry. */
export function buildAuditRecord(entry: McpTrafficEntry, extraWarnings: readonly string[] = []): AuditLogRecord {
  const serverInfo = sanitizeField(entry.server, MAX_NAME_LENGTH);
  const methodInfo = sanitizeField(entry.method, MAX_NAME_LENGTH);
  const entryIdInfo = sanitizeField(entry.id, MAX_NAME_LENGTH);
  const toolInfo = extractToolName(entry.method, entry.params);
  const tsMs = Number.isFinite(entry.timestamp) ? entry.timestamp : Date.now();
  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    timestamp: new Date(tsMs).toISOString(),
    entryId: nonEmptyOrUnknown(entryIdInfo.text),
    server: nonEmptyOrUnknown(serverInfo.text),
    method: nonEmptyOrUnknown(methodInfo.text),
    tool: toolInfo.tool,
    initiator: entry.initiator === "server" ? "server" : "client",
    status: entry.status,
    latencyMs: normalizeLatency(entry.latencyMs),
    argKeys: entry.method === "tools/call" ? extractArgKeys(entry.params) : [],
    ...errorFields(entry.error),
    warnings: collectWarnings(entry, serverInfo.hadUnsafe || methodInfo.hadUnsafe || toolInfo.hadUnsafe, extraWarnings),
  };
}

function nonEmptyOrUnknown(text: string): string { return text || "unknown"; }
