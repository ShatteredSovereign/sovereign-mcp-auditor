/**
 * @file session.ts
 * @description A journal of the config files one editor window rewrote, so
 * they can be put back even if that window never got to clean up (a crash, a
 * killed process, a power cut).
 *
 * Each window that enables monitoring writes `sessions/<pid>.json` in the
 * extension's storage folder:
 *
 * ```json
 * { "version": 1, "pid": 4242, "startedAt": "...", "ipcPath": "...",
 *   "files": [{ "path": "...", "source": "vscode-mcp", "backupPath": "...", "writtenHash": "..." }] }
 * ```
 *
 * The journal is written before a file is rewritten and updated after, and
 * removed once every file is restored. On activation, a journal whose process
 * is no longer running belongs to a window that ended without restoring, and
 * its files are restored then.
 *
 * No VS Code dependency, so it is tested against temporary directories.
 */

import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { readBoundedUtf8 } from "./boundedRead";
import { isKnownSource, type McpConfigSource } from "./configSources";

/** One file a session rewrote. */
export interface SessionFile {
  readonly path: string;
  readonly source: McpConfigSource;
  /** Exact copy of the file before the first rewrite; absent if it already held proxy entries. */
  readonly backupPath?: string;
  /** SHA-256 of the text the session wrote, to tell whether anyone edited the file since. */
  readonly writtenHash: string;
}

/** What one window has rewritten. */
export interface Session {
  readonly version: 1;
  readonly pid: number;
  readonly startedAt: string;
  /** Where this window's proxies report; identifies its proxy entries. */
  readonly ipcPath: string;
  readonly files: readonly SessionFile[];
}

/** A journal found on disk. */
export interface StoredSession {
  readonly journalPath: string;
  readonly session: Session;
}

/** SHA-256 of `text`, hex. */
export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Path of the journal for process `pid`. */
export function journalPathFor(sessionsDir: string, pid: number): string {
  return path.join(sessionsDir, `${pid}.json`);
}

/** Write a journal atomically (temporary file, then rename), so a crash mid-write never leaves half a journal. */
export function saveSession(sessionsDir: string, session: Session): string {
  fs.mkdirSync(sessionsDir, { recursive: true });
  const target = journalPathFor(sessionsDir, session.pid);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(session, null, 2), "utf-8");
  fs.renameSync(temporary, target);
  return target;
}

/** Add or replace one file's record in `session` (matched by path). */
export function withFile(session: Session, file: SessionFile): Session {
  const others = session.files.filter((f) => path.resolve(f.path) !== path.resolve(file.path));
  // Keep the first backup taken for a file: it is the one without proxy entries.
  const previous = session.files.find((f) => path.resolve(f.path) === path.resolve(file.path));
  const backupPath = previous?.backupPath ?? file.backupPath;
  return { ...session, files: [...others, { ...file, ...(backupPath !== undefined ? { backupPath } : {}) }] };
}

function asObj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function parseSessionFile(value: unknown): SessionFile | null {
  const record = asObj(value);
  if (!record || typeof record.path !== "string" || typeof record.writtenHash !== "string" || !isKnownSource(record.source)) return null;
  const hasBackup = record.backupPath !== undefined;
  if (hasBackup && typeof record.backupPath !== "string") return null;
  return {
    path: record.path,
    source: record.source,
    writtenHash: record.writtenHash,
    ...(typeof record.backupPath === "string" ? { backupPath: record.backupPath } : {}),
  };
}

function isValidSessionHeader(record: Record<string, unknown>): record is { version: 1; pid: number; startedAt: string; ipcPath: string; files: unknown[] } {
  return (
    record.version === 1 &&
    typeof record.pid === "number" &&
    typeof record.startedAt === "string" &&
    typeof record.ipcPath === "string" &&
    Array.isArray(record.files)
  );
}

/** Parse a journal; null when it is not one this version wrote. */
export function parseSession(text: string): Session | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const record = asObj(raw);
  if (!record || !isValidSessionHeader(record)) return null;
  const files = record.files.map(parseSessionFile);
  return files.some((f) => f === null) ? null : { version: 1, pid: record.pid, startedAt: record.startedAt, ipcPath: record.ipcPath, files: files as SessionFile[] };
}

const MAX_SESSION_JOURNAL_BYTES = 1024 * 1024;

/** Every readable journal in `sessionsDir`. Unreadable ones are left on disk and skipped. */
export function loadSessions(sessionsDir: string): StoredSession[] {
  if (!fs.existsSync(sessionsDir)) return [];
  const found: StoredSession[] = [];
  for (const name of fs.readdirSync(sessionsDir)) {
    if (!/^\d+\.json$/.test(name)) continue;
    const journalPath = path.join(sessionsDir, name);
    let text: string;
    try {
      text = readBoundedUtf8(journalPath, MAX_SESSION_JOURNAL_BYTES, { noFollow: true });
    } catch {
      continue;
    }
    const session = parseSession(text);
    if (session) found.push({ journalPath, session });
  }
  return found;
}

/** Delete a journal; a missing one is fine. */
export function removeJournal(journalPath: string): void {
  fs.rmSync(journalPath, { force: true });
}

/**
 * True while process `pid` exists. A process owned by another user counts as
 * alive (EPERM). A reused pid also counts as alive, so recovery waits rather
 * than restoring files another window is still using.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
