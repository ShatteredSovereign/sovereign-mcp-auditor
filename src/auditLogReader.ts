/**
 * @file auditLogReader.ts
 * @description Read, filter, and format persisted JSONL MCP audit logs for
 * incident review. Pure Node.js (no VS Code dependency).
 */

import * as fs from "fs";
import * as path from "path";
import { readBoundedUtf8 } from "./boundedRead";
import { MAX_NESTING } from "./jsonc";
import { exceedsMaxNesting } from "./jsonNesting";
import { AUDIT_SCHEMA_VERSION, DEFAULT_AUDIT_FILENAME, sanitizeField, type AuditLogRecord } from "./auditLog";
import type { CallStatus } from "./trafficLog";

export const AUDIT_EXPORT_FORMATS = ["table", "json", "jsonl", "csv"] as const;
export type AuditExportFormat = (typeof AUDIT_EXPORT_FORMATS)[number];

const MAX_ERROR_LEN = 200;
const MAX_ARG_KEY_LEN = 80;
const MAX_WARNING_LEN = 120;
const MAX_CSV_CELL_LEN = 400;
const TABLE_SERVER_COL = 40;
const TABLE_METHOD_COL = 32;
const TABLE_TOOL_COL = 40;
const TABLE_WARNING_COL = 60;

/** Result returned by {@link readAuditLog}. */
export interface ReadAuditLogResult {
  readonly records: AuditLogRecord[];
  readonly skippedLines: number;
  readonly filesRead: readonly string[];
}

/** Filter criteria accepted by {@link filterAuditRecords}. */
export interface AuditFilter {
  readonly server?: string;
  readonly tool?: string;
  readonly method?: string;
  readonly status?: CallStatus;
  readonly sinceMs?: number;
  readonly untilMs?: number;
  readonly warningsOnly?: boolean;
  readonly limit?: number;
}

const VALID_STATUSES = new Set<string>(["pending", "success", "error", "timeout"]);
/** Maximum bytes read from a single audit log file (64 MiB). */
export const MAX_AUDIT_LOG_BYTES = 64 * 1024 * 1024;

/** Discover log files to read in chronological order (oldest rotated first, active file last). */
export function discoverAuditFiles(targetPath: string, includeRotated = true): string[] {
  const st = fs.lstatSync(targetPath);
  if (st.isSymbolicLink()) throw new Error(`refusing symlinked audit log path: ${targetPath}`);
  const active = st.isDirectory() ? path.join(targetPath, DEFAULT_AUDIT_FILENAME) : targetPath;
  return collectRotatedAndActive(active, includeRotated);
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
}

function listRotatedFiles(dir: string, stem: string, ext: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const pattern = new RegExp(`^${escapeRegex(stem)}\\.(\\d+)${escapeRegex(ext)}$`);
  const rotated: Array<{ index: number; fullPath: string }> = [];
  for (const name of fs.readdirSync(dir)) {
    const m = pattern.exec(name);
    const idx = m?.[1] !== undefined ? Number.parseInt(m[1], 10) : 0;
    if (Number.isFinite(idx) && idx > 0) rotated.push({ index: idx, fullPath: path.join(dir, name) });
  }
  rotated.sort((a, b) => b.index - a.index);
  return rotated.map((r) => r.fullPath);
}

function collectRotatedAndActive(activePath: string, includeRotated: boolean): string[] {
  const dir = path.dirname(activePath);
  const ext = path.extname(activePath);
  const stem = ext.length > 0 ? path.basename(activePath, ext) : path.basename(activePath);
  const out = includeRotated ? listRotatedFiles(dir, stem, ext) : [];
  if (fs.existsSync(activePath)) out.push(activePath);
  return out;
}

function parseStringList(value: unknown, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").map((item) => sanitizeField(item, maxLen).text);
}

function parseOptionalError(obj: Record<string, unknown>): { errorCode?: number; errorMessage?: string } {
  const out: { errorCode?: number; errorMessage?: string } = {};
  if (typeof obj.errorCode === "number" && Number.isFinite(obj.errorCode)) out.errorCode = obj.errorCode;
  if (typeof obj.errorMessage === "string") out.errorMessage = sanitizeField(obj.errorMessage, MAX_ERROR_LEN).text;
  return out;
}

function parseRawObject(line: string): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(line);
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || exceedsMaxNesting(raw, MAX_NESTING)) return null;
    return raw as Record<string, unknown>;
  } catch {
    return null;
  }
}

function hasRequiredAuditStrings(obj: Record<string, unknown>): obj is Record<string, unknown> & { timestamp: string; server: string; method: string } {
  return (
    typeof obj.timestamp === "string" &&
    typeof obj.server === "string" &&
    typeof obj.method === "string" &&
    Number.isFinite(Date.parse(obj.timestamp))
  );
}

function parseStatus(value: unknown): CallStatus {
  return typeof value === "string" && VALID_STATUSES.has(value) ? (value as CallStatus) : "success";
}

function parseLatency(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseAuditLine(line: string): AuditLogRecord | null {
  const obj = parseRawObject(line);
  if (!obj || !hasRequiredAuditStrings(obj)) return null;
  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    timestamp: obj.timestamp,
    entryId: typeof obj.entryId === "string" ? sanitizeField(obj.entryId).text : "unknown",
    server: sanitizeField(obj.server).text || "unknown",
    method: sanitizeField(obj.method).text || "unknown",
    tool: typeof obj.tool === "string" ? sanitizeField(obj.tool).text : null,
    initiator: obj.initiator === "server" ? "server" : "client",
    status: parseStatus(obj.status),
    latencyMs: parseLatency(obj.latencyMs),
    argKeys: parseStringList(obj.argKeys, MAX_ARG_KEY_LEN),
    ...parseOptionalError(obj),
    warnings: parseStringList(obj.warnings, MAX_WARNING_LEN),
  };
}

/** Parse raw JSONL text, counting and skipping blank or malformed lines. */
export function parseAuditJsonl(content: string): { records: AuditLogRecord[]; skippedLines: number } {
  const records: AuditLogRecord[] = [];
  let skippedLines = 0;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parsed = parseAuditLine(line);
    if (parsed) records.push(parsed);
    else skippedLines++;
  }
  return { records, skippedLines };
}

/** Read one audit log file or directory of rotated audit logs. */
export function readAuditLog(targetPath: string, options: { includeRotated?: boolean; maxBytes?: number } = {}): ReadAuditLogResult {
  const maxBytes = options.maxBytes ?? MAX_AUDIT_LOG_BYTES;
  const files = discoverAuditFiles(targetPath, options.includeRotated ?? true);
  const records: AuditLogRecord[] = [];
  let skippedLines = 0;
  for (const file of files) {
    const parsed = parseAuditJsonl(readBoundedUtf8(file, maxBytes, { noFollow: true }));
    for (const rec of parsed.records) records.push(rec);
    skippedLines += parsed.skippedLines;
  }
  records.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return { records, skippedLines, filesRead: files };
}

function matchesText(actual: string | null, expected: string | undefined): boolean {
  if (expected === undefined) return true;
  return actual !== null && actual.toLowerCase() === expected.toLowerCase();
}

function matchesTimeWindow(timestamp: string, sinceMs: number | undefined, untilMs: number | undefined): boolean {
  if (sinceMs === undefined && untilMs === undefined) return true;
  const ts = Date.parse(timestamp);
  if (sinceMs !== undefined && ts < sinceMs) return false;
  return untilMs === undefined || ts <= untilMs;
}

function matchesFilter(record: AuditLogRecord, filter: AuditFilter): boolean {
  if (!matchesText(record.server, filter.server)) return false;
  if (!matchesText(record.tool, filter.tool)) return false;
  if (!matchesText(record.method, filter.method)) return false;
  if (filter.status !== undefined && record.status !== filter.status) return false;
  if (filter.warningsOnly === true && record.warnings.length === 0) return false;
  return matchesTimeWindow(record.timestamp, filter.sinceMs, filter.untilMs);
}

/** Filter audit records chronologically. `limit` keeps the most recent N matching records. */
export function filterAuditRecords(records: readonly AuditLogRecord[], filter: AuditFilter): AuditLogRecord[] {
  const matched = records.filter((r) => matchesFilter(r, filter));
  if (filter.limit !== undefined && Number.isFinite(filter.limit) && filter.limit >= 0) {
    const n = Math.floor(filter.limit);
    return n === 0 ? [] : matched.slice(-n);
  }
  return matched;
}

function csvCell(raw: string): string {
  const clean = sanitizeField(raw, MAX_CSV_CELL_LEN).text;
  const neutralized = /^[=+\-@]/.test(clean) ? "'" + clean : clean;
  return /[",\r\n]/.test(neutralized) ? `"${neutralized.replace(/"/g, '""')}"` : neutralized;
}

function formatCsv(records: readonly AuditLogRecord[]): string {
  const header = "timestamp,server,method,tool,initiator,status,latencyMs,argKeys,errorCode,warnings";
  const rows = records.map((r) =>
    [
      csvCell(r.timestamp),
      csvCell(r.server),
      csvCell(r.method),
      csvCell(r.tool ?? ""),
      csvCell(r.initiator),
      csvCell(r.status),
      r.latencyMs === null ? "" : String(r.latencyMs),
      csvCell(r.argKeys.join(";")),
      r.errorCode === undefined ? "" : String(r.errorCode),
      csvCell(r.warnings.join(";")),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

function toTableRow(r: AuditLogRecord): string[] {
  return [
    r.timestamp,
    sanitizeField(r.server, TABLE_SERVER_COL).text,
    sanitizeField(r.method, TABLE_METHOD_COL).text,
    r.tool ? sanitizeField(r.tool, TABLE_TOOL_COL).text : "-",
    r.status,
    r.latencyMs === null ? "-" : `${r.latencyMs}ms`,
    r.warnings.length > 0 ? sanitizeField(r.warnings.join(", "), TABLE_WARNING_COL).text : "-",
  ];
}

function formatTable(records: readonly AuditLogRecord[], skippedLines: number): string {
  if (records.length === 0) {
    const note = skippedLines > 0 ? ` (${skippedLines} malformed line(s) skipped)` : "";
    return `No matching MCP audit records.${note}`;
  }
  const headers = ["TIME (UTC)", "SERVER", "METHOD", "TOOL", "STATUS", "LATENCY", "WARNINGS"];
  const rows = records.map(toTableRow);
  const widths = headers.map((h, col) => Math.max(h.length, ...rows.map((row) => (row[col] ?? "").length)));
  const pad = (cols: readonly string[]) => cols.map((c, i) => c.padEnd(widths[i] ?? 0)).join("  ").trimEnd();
  const lines = [pad(headers), pad(widths.map((w) => "-".repeat(w))), ...rows.map(pad)];
  if (skippedLines > 0) lines.push("", `Note: ${skippedLines} malformed/partial JSONL line(s) skipped.`);
  return lines.join("\n");
}

/** Format filtered audit records in the requested output format. */
export function formatAuditTimeline(records: readonly AuditLogRecord[], format: AuditExportFormat, skippedLines = 0): string {
  switch (format) {
    case "json":
      return JSON.stringify({ schemaVersion: AUDIT_SCHEMA_VERSION, count: records.length, skippedLines, records }, null, 2);
    case "jsonl":
      return records.map((r) => JSON.stringify(r)).join("\n");
    case "csv":
      return formatCsv(records);
    case "table":
      return formatTable(records, skippedLines);
  }
}
