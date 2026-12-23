/**
 * @file auditLogReader.ts
 * @description Read, filter, and format persisted JSONL MCP audit logs for
 * incident review. Pure Node.js (no VS Code dependency) so the CLI and the
 * extension's export command share one implementation.
 *
 * Contract:
 * - Never crashes on corrupted, truncated, or non-JSON lines: counts and skips
 *   them cleanly so partial crash writes do not block an incident review.
 * - Reads rotated files (`audit.N.jsonl` ... `audit.1.jsonl` -> `audit.jsonl`)
 *   in chronological order when given a directory or active file with rotations.
 * - Sanitizes terminal output and neutralizes CSV formula injection.
 */

import * as fs from "fs";
import * as path from "path";
import { AUDIT_SCHEMA_VERSION, DEFAULT_AUDIT_FILENAME, sanitizeField, type AuditLogRecord } from "./auditLog";
import type { CallStatus } from "./trafficLog";

export const AUDIT_EXPORT_FORMATS = ["table", "json", "jsonl", "csv"] as const;
export type AuditExportFormat = (typeof AUDIT_EXPORT_FORMATS)[number];

export interface ReadAuditLogResult {
  readonly records: AuditLogRecord[];
  readonly skippedLines: number;
  readonly filesRead: readonly string[];
}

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

/** Discover log files to read in chronological order (oldest rotated first, active file last). */
export function discoverAuditFiles(targetPath: string, includeRotated = true): string[] {
  const st = fs.statSync(targetPath);
  if (st.isDirectory()) {
    const active = path.join(targetPath, DEFAULT_AUDIT_FILENAME);
    return collectRotatedAndActive(active, includeRotated);
  }
  return collectRotatedAndActive(targetPath, includeRotated);
}

function collectRotatedAndActive(activePath: string, includeRotated: boolean): string[] {
  const dir = path.dirname(activePath);
  const ext = path.extname(activePath);
  const stem = ext.length > 0 ? path.basename(activePath, ext) : path.basename(activePath);
  const rotated: Array<{ index: number; fullPath: string }> = [];

  if (includeRotated && fs.existsSync(dir)) {
    const escapedStem = stem.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const escapedExt = ext.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^${escapedStem}\\.(\\d+)${escapedExt}$`);
    for (const name of fs.readdirSync(dir)) {
      const m = pattern.exec(name);
      if (!m || m[1] === undefined) continue;
      const idx = Number.parseInt(m[1], 10);
      if (Number.isFinite(idx) && idx > 0) {
        rotated.push({ index: idx, fullPath: path.join(dir, name) });
      }
    }
    // Highest index is oldest.
    rotated.sort((a, b) => b.index - a.index);
  }

  const out = rotated.map((r) => r.fullPath);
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
  if (typeof obj.errorMessage === "string") out.errorMessage = sanitizeField(obj.errorMessage, 200).text;
  return out;
}

function parseAuditLine(line: string): AuditLogRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.timestamp !== "string" || typeof obj.server !== "string" || typeof obj.method !== "string") return null;
  if (!Number.isFinite(Date.parse(obj.timestamp))) return null;
  const status = typeof obj.status === "string" && VALID_STATUSES.has(obj.status) ? (obj.status as CallStatus) : "success";
  const latencyMs = typeof obj.latencyMs === "number" && Number.isFinite(obj.latencyMs) && obj.latencyMs >= 0 ? obj.latencyMs : null;

  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    timestamp: obj.timestamp,
    entryId: typeof obj.entryId === "string" ? sanitizeField(obj.entryId).text : "unknown",
    server: sanitizeField(obj.server).text || "unknown",
    method: sanitizeField(obj.method).text || "unknown",
    tool: typeof obj.tool === "string" ? sanitizeField(obj.tool).text : null,
    initiator: obj.initiator === "server" ? "server" : "client",
    status,
    latencyMs,
    argKeys: parseStringList(obj.argKeys, 80),
    ...parseOptionalError(obj),
    warnings: parseStringList(obj.warnings, 120),
  };
}

/** Parse raw JSONL text, counting and skipping blank or malformed lines. */
export function parseAuditJsonl(content: string): { records: AuditLogRecord[]; skippedLines: number } {
  const records: AuditLogRecord[] = [];
  let skippedLines = 0;
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parsed = parseAuditLine(line);
    if (parsed) records.push(parsed);
    else skippedLines++;
  }
  return { records, skippedLines };
}

/** Read one audit log file or directory of rotated audit logs. */
export function readAuditLog(targetPath: string, options: { includeRotated?: boolean } = {}): ReadAuditLogResult {
  const files = discoverAuditFiles(targetPath, options.includeRotated ?? true);
  const records: AuditLogRecord[] = [];
  let skippedLines = 0;
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const parsed = parseAuditJsonl(content);
    for (const rec of parsed.records) records.push(rec);
    skippedLines += parsed.skippedLines;
  }
  records.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return { records, skippedLines, filesRead: files };
}

function matchesFilter(record: AuditLogRecord, filter: AuditFilter): boolean {
  if (filter.server !== undefined && record.server.toLowerCase() !== filter.server.toLowerCase()) return false;
  if (filter.tool !== undefined && (record.tool === null || record.tool.toLowerCase() !== filter.tool.toLowerCase())) return false;
  if (filter.method !== undefined && record.method.toLowerCase() !== filter.method.toLowerCase()) return false;
  if (filter.status !== undefined && record.status !== filter.status) return false;
  if (filter.warningsOnly === true && record.warnings.length === 0) return false;
  if (filter.sinceMs !== undefined || filter.untilMs !== undefined) {
    const ts = Date.parse(record.timestamp);
    if (filter.sinceMs !== undefined && ts < filter.sinceMs) return false;
    if (filter.untilMs !== undefined && ts > filter.untilMs) return false;
  }
  return true;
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

/** Escape a CSV cell per RFC 4180 and neutralize spreadsheet formula prefixes. */
function csvCell(raw: string): string {
  const clean = sanitizeField(raw, 400).text;
  const neutralized = /^[=+\-@]/.test(clean) ? "'" + clean : clean;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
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
    ].join(",")
  );
  return [header, ...rows].join("\n");
}

function formatTable(records: readonly AuditLogRecord[], skippedLines: number): string {
  if (records.length === 0) {
    const note = skippedLines > 0 ? ` (${skippedLines} malformed line(s) skipped)` : "";
    return `No matching MCP audit records.${note}`;
  }
  const headers = ["TIME (UTC)", "SERVER", "METHOD", "TOOL", "STATUS", "LATENCY", "WARNINGS"];
  const rows = records.map((r) => [
    r.timestamp,
    sanitizeField(r.server, 40).text,
    sanitizeField(r.method, 32).text,
    r.tool ? sanitizeField(r.tool, 40).text : "-",
    r.status,
    r.latencyMs === null ? "-" : `${r.latencyMs}ms`,
    r.warnings.length > 0 ? sanitizeField(r.warnings.join(", "), 60).text : "-",
  ]);
  const widths = headers.map((h, col) => Math.max(h.length, ...rows.map((row) => (row[col] ?? "").length)));
  const pad = (cols: readonly string[]) => cols.map((c, i) => c.padEnd(widths[i] ?? 0)).join("  ").trimEnd();
  const lines = [
    pad(headers),
    pad(widths.map((w) => "-".repeat(w))),
    ...rows.map(pad),
  ];
  if (skippedLines > 0) {
    lines.push("", `Note: ${skippedLines} malformed/partial JSONL line(s) skipped.`);
  }
  return lines.join("\n");
}

/** Format filtered audit records in the requested output format. */
export function formatAuditTimeline(
  records: readonly AuditLogRecord[],
  format: AuditExportFormat,
  skippedLines = 0
): string {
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
