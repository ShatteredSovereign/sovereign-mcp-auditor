/**
 * @file auditLog.ts
 * @description Persistent, local-only, append-only JSONL audit trail for
 * proxied MCP calls.
 */

import * as fs from "fs";
import * as path from "path";
import type { McpTrafficEntry } from "./trafficLog";
import { AUDIT_SCHEMA_VERSION, buildAuditRecord, sanitizeField, type AuditLogRecord } from "./auditLogRecord";

export { AUDIT_SCHEMA_VERSION, buildAuditRecord, sanitizeField, type AuditLogRecord };

export const DEFAULT_AUDIT_FILENAME = "audit.jsonl";
export const DEFAULT_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MIN_FILE_SIZE_BYTES = 256;
export const MAX_FILE_SIZE_BYTES = 500 * 1024 * 1024; // 500 MiB
export const DEFAULT_MAX_FILES = 5;
export const MAX_ROTATED_FILES = 100;
const MAX_LOGGED_IDS = 10_000;

/** Configuration for {@link PersistentAuditLog}. */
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

function assertDirNotSymlink(dir: string): void {
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) {
    throw new Error("Refusing to write audit log inside a symlinked directory.");
  }
}

/** Check that neither the target file nor its parent directory is a symlink. */
function assertNoSymlinkAtTarget(targetPath: string): void {
  assertDirNotSymlink(path.dirname(targetPath));
  let st: fs.Stats;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink()) throw new Error("Refusing to write audit log through a symbolic link.");
  if (!st.isFile()) throw new Error("Audit log target exists and is not a regular file.");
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
