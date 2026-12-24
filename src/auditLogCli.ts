/**
 * @file auditLogCli.ts
 * @description Read-only CLI subcommand `sovereign-mcp-auditor audit-log` for
 * inspecting and filtering persisted JSONL MCP audit logs from the terminal.
 */

import * as fs from "fs";
import * as path from "path";
import { parseArgs } from "node:util";
import {
  AUDIT_EXPORT_FORMATS,
  filterAuditRecords,
  formatAuditTimeline,
  readAuditLog,
  type AuditExportFormat,
  type AuditFilter,
} from "./auditLogReader";
import type { CallStatus } from "./trafficLog";
import { EXIT_OK, EXIT_USAGE } from "./scanReport";

export const AUDIT_LOG_USAGE = `Usage: sovereign-mcp-auditor audit-log <file-or-dir> [options]

Read and filter a local Sovereign MCP Auditor JSONL audit log for incident review.
Read-only: never modifies the log file.

Options:
  --file <path>           Path to audit.jsonl or an audit-logs directory (alternative to positional path)
  --server <name>         Filter by exact server name (case-insensitive)
  --tool <name>           Filter by exact MCP tool name (case-insensitive)
  --method <name>         Filter by JSON-RPC method (e.g. tools/call)
  --status <status>       Filter by status: success, error, timeout, or pending
  --since <ISO-8601>      Include calls at or after this timestamp (e.g. 2026-12-22T00:00:00Z)
  --until <ISO-8601>      Include calls at or before this timestamp
  --warnings-only         Show only calls that triggered security warnings
  --limit <n>             Keep only the most recent N matching calls
  --no-rotated            Read only the named file, not rotated audit.N.jsonl siblings
  --format <format>       table (default), json, jsonl, or csv
  -h, --help              Show this help`;

/** Injectable I/O callbacks for the `audit-log` CLI subcommand. */
export interface AuditLogCliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly cwd: string;
}

const VALID_STATUSES = new Set<string>(["success", "error", "timeout", "pending"]);

function parseTimestampOption(name: string, value: string | undefined): { ok: true; ms?: number } | { ok: false; error: string } {
  if (value === undefined) return { ok: true };
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return { ok: false, error: `${name} must be a valid ISO-8601 timestamp, not '${value}'` };
  return { ok: true, ms };
}

function parseLimitOption(value: string | undefined): { ok: true; limit?: number } | { ok: false; error: string } {
  if (value === undefined) return { ok: true };
  if (!/^\d+$/.test(value)) return { ok: false, error: `--limit must be a non-negative integer, not '${value}'` };
  return { ok: true, limit: Number.parseInt(value, 10) };
}

interface ParsedAuditCli {
  readonly target: string;
  readonly format: AuditExportFormat;
  readonly includeRotated: boolean;
  readonly filter: AuditFilter;
}

function parseAuditArgs(argv: readonly string[], cwd: string): { kind: "help" } | { kind: "error"; message: string } | { kind: "run"; opts: ParsedAuditCli } {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        file: { type: "string" },
        server: { type: "string" },
        tool: { type: "string" },
        method: { type: "string" },
        status: { type: "string" },
        since: { type: "string" },
        until: { type: "string" },
        "warnings-only": { type: "boolean", default: false },
        limit: { type: "string" },
        "no-rotated": { type: "boolean", default: false },
        format: { type: "string", default: "table" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    return { kind: "error", message: (err as Error).message };
  }

  const v = parsed.values;
  if (v.help) return { kind: "help" };
  if (parsed.positionals.length > 1) return { kind: "error", message: "too many positional arguments (expected at most one path)" };
  if (v.file !== undefined && parsed.positionals.length > 0) return { kind: "error", message: "pass either a positional path or --file, not both" };
  const rawTarget = v.file ?? parsed.positionals[0];
  if (!rawTarget) return { kind: "error", message: "missing path to audit log file or directory" };

  const format = v.format ?? "table";
  if (!(AUDIT_EXPORT_FORMATS as readonly string[]).includes(format)) {
    return { kind: "error", message: `--format must be one of ${AUDIT_EXPORT_FORMATS.join(", ")}, not '${format}'` };
  }
  if (v.status !== undefined && !VALID_STATUSES.has(v.status)) {
    return { kind: "error", message: `--status must be one of success, error, timeout, pending, not '${v.status}'` };
  }
  const since = parseTimestampOption("--since", v.since);
  if (!since.ok) return { kind: "error", message: since.error };
  const until = parseTimestampOption("--until", v.until);
  if (!until.ok) return { kind: "error", message: until.error };
  const limit = parseLimitOption(v.limit);
  if (!limit.ok) return { kind: "error", message: limit.error };

  return {
    kind: "run",
    opts: {
      target: path.resolve(cwd, rawTarget),
      format: format as AuditExportFormat,
      includeRotated: !v["no-rotated"],
      filter: buildAuditFilter(v, since.ms, until.ms, limit.limit),
    },
  };
}

/** Run `sovereign-mcp-auditor audit-log`. Never rejects. */
export function runAuditLogCli(argv: readonly string[], io: AuditLogCliIo): number {
  const parsed = parseAuditArgs(argv, io.cwd);
  if (parsed.kind === "help") {
    io.stdout(AUDIT_LOG_USAGE);
    return EXIT_OK;
  }
  if (parsed.kind === "error") {
    io.stderr(`sovereign-mcp-auditor audit-log: ${parsed.message}\n\n${AUDIT_LOG_USAGE}`);
    return EXIT_USAGE;
  }
  if (!fs.existsSync(parsed.opts.target)) {
    io.stderr(`sovereign-mcp-auditor audit-log: path does not exist: ${parsed.opts.target}`);
    return EXIT_USAGE;
  }
  try {
    const { records, skippedLines } = readAuditLog(parsed.opts.target, { includeRotated: parsed.opts.includeRotated });
    const filtered = filterAuditRecords(records, parsed.opts.filter);
    io.stdout(formatAuditTimeline(filtered, parsed.opts.format, skippedLines));
    return EXIT_OK;
  } catch (err) {
    io.stderr(`sovereign-mcp-auditor audit-log: failed to read log: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT_USAGE;
  }
}

function buildAuditFilter(
  v: { server?: string; tool?: string; method?: string; status?: string; "warnings-only": boolean },
  sinceMs: number | undefined,
  untilMs: number | undefined,
  limit: number | undefined,
) {
  return {
    ...(v.server !== undefined ? { server: v.server } : {}),
    ...(v.tool !== undefined ? { tool: v.tool } : {}),
    ...(v.method !== undefined ? { method: v.method } : {}),
    ...(v.status !== undefined ? { status: v.status as CallStatus } : {}),
    ...(sinceMs !== undefined ? { sinceMs } : {}),
    ...(untilMs !== undefined ? { untilMs } : {}),
    warningsOnly: v["warnings-only"],
    ...(limit !== undefined ? { limit } : {}),
  };
}
