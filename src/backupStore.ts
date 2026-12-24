/**
 * @file backupStore.ts
 * @description Byte-exact backups of MCP config files, plus the sidecar
 * metadata needed to put each one back where it came from.
 *
 * Every backup is a pair of files in one directory:
 *
 * - `<source>-backup-<timestamp>.json`      the original file contents
 * - `<source>-backup-<timestamp>.meta.json` `{ source, originalPath, createdAt }`
 *
 * The module has no VS Code dependency: callers pass the backup directory in,
 * so it can be tested against a temporary directory.
 */

import * as fs from "fs";
import * as path from "path";
import { readBoundedUtf8 } from "./boundedRead";

const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
import { commandIsProxyLayer } from "./unwrapProxy";
import { isKnownSource, type McpConfigSource } from "./configSources";

/** Where an MCP config came from. */
export type BackupSource = McpConfigSource;

/** Sidecar metadata stored next to every backup. */
export interface BackupMeta {
  readonly source: BackupSource;
  /** Absolute path of the file the backup was taken from. */
  readonly originalPath: string;
  /** ISO-8601 time the backup was taken. */
  readonly createdAt: string;
}

/** A backup found on disk, with its metadata. */
export interface BackupRecord {
  readonly backupPath: string;
  readonly meta: BackupMeta;
}

const BACKUP_INFIX = "-backup-";
const META_SUFFIX = ".meta.json";

/** Return the sidecar path that belongs to a backup file path. */
export function metaPathFor(backupPath: string): string {
  return backupPath.replace(/\.json$/, META_SUFFIX);
}

function parseMeta(text: string): BackupMeta | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!isKnownSource(record.source)) return null;
  if (typeof record.originalPath !== "string" || typeof record.createdAt !== "string") return null;
  return { source: record.source, originalPath: record.originalPath, createdAt: record.createdAt };
}

/**
 * Copy `filePath` into `backupDir` and write its sidecar.
 *
 * @returns the path of the new backup file
 * @throws if the file cannot be copied or the sidecar cannot be written
 */
export function createBackup(
  backupDir: string,
  source: BackupSource,
  filePath: string,
  now: Date = new Date()
): string {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `${source}${BACKUP_INFIX}${stamp}.json`);
  fs.copyFileSync(filePath, backupPath);
  const meta: BackupMeta = { source, originalPath: path.resolve(filePath), createdAt: now.toISOString() };
  fs.writeFileSync(metaPathFor(backupPath), JSON.stringify(meta, null, 2), "utf-8");
  return backupPath;
}

/** List every backup that has readable metadata, oldest first. */
function loadBackupRecord(backupDir: string, name: string): BackupRecord | null {
  if (!name.includes(BACKUP_INFIX) || !name.endsWith(".json") || name.endsWith(META_SUFFIX)) return null;
  const backupPath = path.join(backupDir, name);
  const metaFile = metaPathFor(backupPath);
  if (!fs.existsSync(metaFile)) return null;
  const meta = parseMeta(fs.readFileSync(metaFile, "utf-8"));
  return meta ? { backupPath, meta } : null;
}

/** List every backup that has readable metadata, oldest first. */
export function listBackups(backupDir: string): BackupRecord[] {
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .sort()
    .map((name) => loadBackupRecord(backupDir, name))
    .filter((r): r is BackupRecord => r !== null)
    .sort((a, b) => a.meta.createdAt.localeCompare(b.meta.createdAt));
}

/** True when the backup text still contains an auditor proxy entry. */
export function backupContainsProxyLayer(text: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  return containsProxyLayer(value);
}

function containsProxyLayer(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsProxyLayer);
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const args = Array.isArray(record.args) ? (record.args as unknown[]).filter((a): a is string => typeof a === "string") : undefined;
  if (typeof record.command === "string" && commandIsProxyLayer(record.command, args)) return true;
  return Object.values(record).some(containsProxyLayer);
}

/**
 * The newest backup for `source` and `filePath` if it is byte-identical to the
 * file as it stands, so another backup would add nothing.
 */
export function newestMatchingBackup(backupDir: string, source: BackupSource, filePath: string): string | undefined {
  const newest = listBackups(backupDir)
    .filter((record) => record.meta.source === source && record.meta.originalPath === path.resolve(filePath))
    .pop();
  if (!newest) return undefined;
  try {
    return readBoundedUtf8(newest.backupPath, MAX_BACKUP_BYTES) === readBoundedUtf8(filePath, MAX_BACKUP_BYTES) ? newest.backupPath : undefined;
  } catch {
    return undefined;
  }
}

/** True when the newest backup for `source` and `filePath` is byte-identical to the file. */
export function newestBackupMatches(backupDir: string, source: BackupSource, filePath: string): boolean {
  return newestMatchingBackup(backupDir, source, filePath) !== undefined;
}
