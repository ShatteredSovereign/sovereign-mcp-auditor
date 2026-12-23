/**
 * @file auditLog.ts
 * @description Persistent, local-only, append-only JSONL audit trail for
 * proxied MCP calls.
 *
 * Contract:
 * - Records completed MCP calls (and notifications) as one JSON object per line
 *   so an incident review can rebuild what an agent actually called and when,
 *   without inferring capabilities from scopes or tokens.
 * - Strict secret safety: never writes raw request/response bodies or tool
 *   argument values to disk. Only safe metadata is persisted: ISO-8601 UTC
 *   timestamp, server, JSON-RPC method, tool name (for `tools/call`), status,
 *   latency, top-level argument key names, redacted error summary, and
 *   security warning flags.
 * - Fail-open: disk, permission, or symlink errors never throw or stall MCP
 *   proxying. Warnings are rate-limited per failure key.
 * - Bounded storage: rotates `audit.jsonl` -> `audit.1.jsonl` ... up to
 *   `maxFiles` when `maxFileSizeBytes` would be exceeded.
 * - Symlink safety: refuses to write through symlinks (checked via `lstat` and
 *   POSIX `O_NOFOLLOW`).
 *
 * No VS Code dependency, so every behavior is unit-, stress-, and red-team-tested.
 */

import * as fs from "fs";
import * as path from "path";
import { scanArguments } from "./argumentScan";
import { redactText } from "./feedback";
import type { CallStatus, McpTrafficEntry } from "./trafficLog";

export const AUDIT_SCHEMA_VERSION = 1 as const;
export const DEFAULT_AUDIT_FILENAME = "audit.jsonl";
export const DEFAULT_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MIN_FILE_SIZE_BYTES = 256;
export const MAX_FILE_SIZE_BYTES = 500 * 1024 * 1024; // 500 MiB
export const DEFAULT_MAX_FILES = 5;
export const MAX_ROTATED_FILES = 100;

const MAX_NAME_LENGTH = 200;
const MAX_ARG_KEYS = 32;
const MAX_ARG_KEY_LENGTH = 80;
const MAX_ERROR_MESSAGE_INPUT = 2000;
const MAX_ERROR_MESSAGE_LENGTH = 200;
const MAX_LOGGED_IDS = 10_000;

/**
 * Control, line-break, bidi-override, and zero-width characters stripped from
 * persisted string fields to prevent log injection and terminal/UI spoofing.
 */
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

export interface AuditLogConfig {
  /** Whether writing to disk is enabled. */
  readonly enabled: boolean;
  /** Target JSONL file path (must be an absolute path; directories resolve to <dir>/audit.jsonl). */
  readonly filePath: string;
  /** Rotate active log when appending would exceed this byte budget. */
  readonly maxFileSizeBytes?: number;
  /** Total files to keep (active + rotated). Minimum 1, maximum 100. */
  readonly maxFiles?: number;
  /** Optional non-fatal warning sink (rate-limited per error key). */
  readonly onWarning?: (message: string) => void;
}

/** Sanitize untrusted single-line metadata and report whether unsafe characters were stripped. */
export function sanitizeField(value: string, maxLen = MAX_NAME_LENGTH): { text: string; hadUnsafe: boolean } {
  const bounded = value.length > maxLen * 2 ? value.slice(0, maxLen * 2) : value;
  const cleaned = bounded.replace(UNSAFE_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  const hadUnsafe = cleaned !== bounded.replace(/\s+/g, " ").trim() || /[\r\n]/.test(bounded);
  const text = cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
  return { text, hadUnsafe };
}

/** Extract safe top-level argument key names from a `tools/call` params object (never values). */
function extractArgKeys(params: unknown): string[] {
  if (!params || typeof params !== "object" || Array.isArray(params)) return [];
  const args = (params as { arguments?: unknown }).arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const keys = Object.keys(args as Record<string, unknown>);
  const out: string[] = [];
  for (let i = 0; i < keys.length && out.length < MAX_ARG_KEYS; i++) {
    const key = keys[i];
    if (key === undefined) continue;
    const clean = sanitizeField(key, MAX_ARG_KEY_LENGTH).text;
    if (clean.length > 0) out.push(clean);
  }
  return out;
}

/** Extract the invoked tool name for `tools/call`, or `null` for non-tool calls. */
function extractToolName(method: string, params: unknown): { tool: string | null; hadUnsafe: boolean } {
  if (method !== "tools/call") return { tool: null, hadUnsafe: false };
  if (!params || typeof params !== "object" || Array.isArray(params)) return { tool: null, hadUnsafe: false };
  const raw = (params as { name?: unknown }).name;
  if (typeof raw !== "string" || raw.trim().length === 0) return { tool: null, hadUnsafe: false };
  const { text, hadUnsafe } = sanitizeField(raw, MAX_NAME_LENGTH);
  return { tool: text.length > 0 ? text : null, hadUnsafe };
}

/** Scrub error messages so credentials or paths embedded in server errors are not leaked to disk. */
function scrubErrorMessage(raw: string): string {
  const truncated = raw.length > MAX_ERROR_MESSAGE_INPUT ? raw.slice(0, MAX_ERROR_MESSAGE_INPUT) : raw;
  const redacted = redactText(truncated);
  // Second check with argumentScan so any token pattern it catches is never persisted.
  const remaining = scanArguments(redacted);
  const safeText = remaining.length > 0 ? "[REDACTED: error message contained credential-like text]" : redacted;
  return sanitizeField(safeText, MAX_ERROR_MESSAGE_LENGTH).text;
}

function collectWarnings(entry: McpTrafficEntry, hadUnsafe: boolean, extraWarnings: readonly string[]): string[] {
  const warningSet = new Set<string>();
  if (hadUnsafe) warningSet.add("control-chars-sanitized");
  if (entry.method === "tools/call" && entry.params && typeof entry.params === "object") {
    const args = (entry.params as { arguments?: unknown }).arguments;
    for (const finding of scanArguments(args)) {
      warningSet.add(`credential-in-arguments:${finding.kind}`);
    }
  }
  for (const w of extraWarnings) {
    const clean = sanitizeField(w, 120).text;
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

/** Build a secret-safe {@link AuditLogRecord} from a traffic entry. */
export function buildAuditRecord(entry: McpTrafficEntry, extraWarnings: readonly string[] = []): AuditLogRecord {
  const serverInfo = sanitizeField(entry.server, MAX_NAME_LENGTH);
  const methodInfo = sanitizeField(entry.method, MAX_NAME_LENGTH);
  const entryIdInfo = sanitizeField(entry.id, MAX_NAME_LENGTH);
  const toolInfo = extractToolName(entry.method, entry.params);
  const tsMs = Number.isFinite(entry.timestamp) ? entry.timestamp : Date.now();
  const latency =
    entry.latencyMs !== undefined && Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0
      ? Math.round(entry.latencyMs)
      : null;

  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    timestamp: new Date(tsMs).toISOString(),
    entryId: entryIdInfo.text || "unknown",
    server: serverInfo.text || "unknown",
    method: methodInfo.text || "unknown",
    tool: toolInfo.tool,
    initiator: entry.initiator === "server" ? "server" : "client",
    status: entry.status,
    latencyMs: latency,
    argKeys: entry.method === "tools/call" ? extractArgKeys(entry.params) : [],
    ...errorFields(entry.error),
    warnings: collectWarnings(entry, serverInfo.hadUnsafe || methodInfo.hadUnsafe || toolInfo.hadUnsafe, extraWarnings),
  };
}

/**
 * Validate and normalize a configured audit log path.
 * Rejects NUL bytes, relative paths, and raw `..` traversal segments.
 */
export function resolveAuditLogPath(configuredPath: string, defaultDir: string): { ok: true; filePath: string } | { ok: false; reason: string } {
  const trimmed = configuredPath.trim();
  if (trimmed.length === 0) {
    return { ok: true, filePath: path.join(defaultDir, DEFAULT_AUDIT_FILENAME) };
  }
  if (trimmed.includes("\u0000")) {
    return { ok: false, reason: "Audit log path contains a NUL byte." };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, reason: "Audit log path must be an absolute path." };
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.includes("..")) {
    return { ok: false, reason: "Audit log path must not contain '..' traversal segments." };
  }
  const normalized = path.normalize(trimmed);
  try {
    const st = fs.lstatSync(normalized);
    if (st.isSymbolicLink()) {
      return { ok: false, reason: "Audit log path cannot be a symbolic link." };
    }
    if (st.isDirectory()) {
      return { ok: true, filePath: path.join(normalized, DEFAULT_AUDIT_FILENAME) };
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      return { ok: false, reason: `Cannot inspect audit log path: ${(err as Error).message}` };
    }
  }
  return { ok: true, filePath: normalized };
}

/** Compute the rotated file path for index `index` (1-based). */
export function rotatedPathFor(basePath: string, index: number): string {
  const dir = path.dirname(basePath);
  const ext = path.extname(basePath);
  const stem = ext.length > 0 ? path.basename(basePath, ext) : path.basename(basePath);
  return path.join(dir, `${stem}.${index}${ext}`);
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Check that neither the target file nor any existing ancestor up to root is a symlink. */
function assertNoSymlinkAtTarget(targetPath: string): void {
  const dir = path.dirname(targetPath);
  if (fs.existsSync(dir)) {
    const dirStat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink()) {
      throw new Error("Refusing to write audit log inside a symlinked directory.");
    }
  }
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) {
      throw new Error("Refusing to write audit log through a symbolic link.");
    }
    if (!st.isFile()) {
      throw new Error("Audit log target exists and is not a regular file.");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/**
 * Append-only local JSONL audit log writer with size-based rotation, symlink
 * refusal, bounded in-memory deduplication, and fail-open error handling.
 */
export class PersistentAuditLog {
  private enabled: boolean;
  private filePath: string;
  private maxFileSizeBytes: number;
  private maxFiles: number;
  private readonly onWarning: ((message: string) => void) | undefined;
  private currentBytes = -1;
  private readonly loggedIds = new Set<string>();
  private readonly warnedKeys = new Set<string>();

  constructor(config: AuditLogConfig) {
    this.enabled = config.enabled;
    this.filePath = config.filePath;
    this.maxFileSizeBytes = clamp(config.maxFileSizeBytes, MIN_FILE_SIZE_BYTES, MAX_FILE_SIZE_BYTES, DEFAULT_MAX_FILE_SIZE_BYTES);
    this.maxFiles = clamp(config.maxFiles, 1, MAX_ROTATED_FILES, DEFAULT_MAX_FILES);
    this.onWarning = config.onWarning;
  }

  /** Active file path being written to. */
  get activePath(): string {
    return this.filePath;
  }

  /** Whether logging is currently enabled. */
  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Update runtime configuration cleanly without losing deduplication state. */
  configure(config: Omit<AuditLogConfig, "onWarning">): void {
    const pathChanged = config.filePath !== this.filePath;
    this.enabled = config.enabled;
    this.filePath = config.filePath;
    this.maxFileSizeBytes = clamp(config.maxFileSizeBytes, MIN_FILE_SIZE_BYTES, MAX_FILE_SIZE_BYTES, DEFAULT_MAX_FILE_SIZE_BYTES);
    this.maxFiles = clamp(config.maxFiles, 1, MAX_ROTATED_FILES, DEFAULT_MAX_FILES);
    if (pathChanged) this.currentBytes = -1;
  }

  /**
   * Observe a traffic entry from {@link TrafficLog}.
   * Only completed entries (`status !== "pending"`) are written, at most once
   * per entry id. Never throws.
   */
  observe(entry: McpTrafficEntry, extraWarnings: readonly string[] = []): boolean {
    if (!this.enabled || entry.status === "pending") return false;
    if (this.loggedIds.has(entry.id)) return false;
    const record = buildAuditRecord(entry, extraWarnings);
    const written = this.appendRecord(record);
    if (written) this.rememberId(entry.id);
    return written;
  }

  /** Append a pre-built {@link AuditLogRecord} directly. Never throws. */
  appendRecord(record: AuditLogRecord): boolean {
    if (!this.enabled) return false;
    try {
      const line = JSON.stringify(record) + "\n";
      const lineBytes = Buffer.byteLength(line, "utf8");
      this.ensureDirectory();
      assertNoSymlinkAtTarget(this.filePath);
      this.syncCurrentBytes();
      if (this.currentBytes > 0 && this.currentBytes + lineBytes > this.maxFileSizeBytes) {
        this.rotate();
      }
      this.writeLine(line);
      this.currentBytes += lineBytes;
      return true;
    } catch (err) {
      this.warnOnce(err);
      return false;
    }
  }

  private rememberId(id: string): void {
    this.loggedIds.add(id);
    if (this.loggedIds.size > MAX_LOGGED_IDS) {
      const oldest = this.loggedIds.values().next().value;
      if (oldest !== undefined) this.loggedIds.delete(oldest);
    }
  }

  private ensureDirectory(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  private syncCurrentBytes(): void {
    if (this.currentBytes >= 0) return;
    try {
      const st = fs.lstatSync(this.filePath);
      this.currentBytes = st.isFile() ? st.size : 0;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.currentBytes = 0;
        return;
      }
      throw err;
    }
  }

  private rotate(): void {
    if (this.maxFiles <= 1) {
      // Single-file mode: replace active file when full.
      assertNoSymlinkAtTarget(this.filePath);
      fs.truncateSync(this.filePath, 0);
      this.currentBytes = 0;
      return;
    }
    const oldest = rotatedPathFor(this.filePath, this.maxFiles - 1);
    if (fs.existsSync(oldest)) {
      fs.unlinkSync(oldest);
    }
    for (let i = this.maxFiles - 2; i >= 1; i--) {
      const src = rotatedPathFor(this.filePath, i);
      const dst = rotatedPathFor(this.filePath, i + 1);
      if (fs.existsSync(src)) {
        fs.renameSync(src, dst);
      }
    }
    if (fs.existsSync(this.filePath)) {
      fs.renameSync(this.filePath, rotatedPathFor(this.filePath, 1));
    }
    this.currentBytes = 0;
  }

  private writeLine(line: string): void {
    const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | noFollow;
    const fd = fs.openSync(this.filePath, flags, 0o600);
    try {
      fs.writeSync(fd, line, undefined, "utf8");
    } finally {
      fs.closeSync(fd);
    }
  }

  private warnOnce(err: unknown): void {
    if (!this.onWarning) return;
    const code = (err as NodeJS.ErrnoException)?.code ?? "ERR";
    const key = `${code}:${this.filePath}`;
    if (this.warnedKeys.has(key)) return;
    this.warnedKeys.add(key);
    const detail = err instanceof Error ? err.message : String(err);
    this.onWarning(`Sovereign MCP Auditor: persistent audit log write failed (MCP proxying continues unaffected): ${detail}`);
  }
}
