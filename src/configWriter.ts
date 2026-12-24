/**
 * @file configWriter.ts
 * @description Rewrites MCP configs so every stdio server runs through the
 * auditor proxy, and puts them back again.
 *
 * Safety rules:
 * - A backup is written before any file is modified (see backupStore.ts).
 * - Enabling twice never wraps a proxy in another proxy, and never backs up an
 *   already-proxied file over the real original.
 * - Restoring puts back only the files one session rewrote (see session.ts).
 *   A file nobody has touched since is copied back from its backup byte for
 *   byte; a file someone edited meanwhile is unwrapped in place, so their edit
 *   is kept. Proxy entries that belong to another window that is still
 *   running are never unwrapped.
 * - Files are edited, not regenerated: only the server entries change, so
 *   comments, trailing commas and formatting elsewhere in a JSONC file (VS Code
 *   `settings.json`, `mcp.json`) are kept. A file that changed on disk since it
 *   was read is not written.
 *
 * The module takes the backup directory as an argument and has no VS Code
 * dependency, so it is tested against temporary directories.
 */

import * as fs from "fs";
import { readBoundedUtf8 } from "./boundedRead";
import { MAX_CONFIG_BYTES, readConfigAt, type ConfigProblem, type McpConfig, type McpServerConfig } from "./configFile";
import { backupContainsProxyLayer, createBackup, newestMatchingBackup } from "./backupStore";
import { serverMapsFor } from "./configSources";
import { hashText, type SessionFile } from "./session";
import { fileNeedsBackup, ORIGINAL_MARKER, planUnwrap, unwrapProxiedServer } from "./unwrapProxy";
import { applyEdits, type JsoncEdit } from "./jsonc";

/** Where the proxy script lives and how it reports back. */
export interface ProxyConfig {
  /** Absolute path to the bundled mcpProxy.js. */
  readonly proxyScriptPath: string;
  /** Socket path the extension listens on for traffic events. */
  readonly ipcSocketPath: string;
}

/** Outcome of {@link rewriteForProxy}. */
export interface RewriteResult {
  readonly success: boolean;
  /** Backup of the file as it was before this rewrite (new, or an identical earlier one). */
  readonly backupPath?: string;
  /** SHA-256 of the text now in the file. */
  readonly writtenHash?: string;
  /** Names of the servers now routed through the proxy. */
  readonly rewrittenServers: readonly string[];
  readonly error?: string;
}

/**
 * What happened to one file on restore:
 * - `restored`: copied back from its backup, byte for byte
 * - `unwrapped`: edited since it was rewritten, so its proxy entries were unwrapped in place and the edit kept
 * - `unchanged`: no proxy entries of a stopped session left in it
 * - `missing`: the file no longer exists
 * - `failed`: see `detail`
 */
export interface RestoreOutcome {
  readonly path: string;
  readonly status: "restored" | "unwrapped" | "unchanged" | "missing" | "failed";
  readonly detail?: string;
}

/** True when a proxy entry reporting to `ipcPath` belongs to another window that is still running. */
export type LiveOwnerCheck = (ipcPath: string | undefined) => boolean;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Rewrite a config file so every stdio server runs through the proxy.
 * Non-stdio servers (http, sse) are left alone: they cannot be intercepted
 * through stdio.
 */
function ensureBackup(config: McpConfig, backupDir: string): { ok: true; backupPath?: string } | { ok: false; error: string } {
  if (!fileNeedsBackup(config.servers)) return { ok: true };
  const existing = newestMatchingBackup(backupDir, config.source, config.filePath);
  if (existing) return { ok: true, backupPath: existing };
  try {
    return { ok: true, backupPath: createBackup(backupDir, config.source, config.filePath) };
  } catch (err) {
    return { ok: false, error: `Failed to create backup: ${errorText(err)}` };
  }
}

function collectProxyEdits(servers: readonly McpServerConfig[], proxyConfig: ProxyConfig): { edits: JsoncEdit[]; rewrittenServers: string[] } {
  const stdio = servers.filter((s) => s.transport === "stdio" && Boolean(s.command));
  return {
    edits: stdio.map((s) => ({ path: s.path, value: buildProxyEntry(s, proxyConfig) })),
    rewrittenServers: stdio.map((s) => s.name),
  };
}

/** Rewrite stdio servers in a discovered MCP config file to run through the auditor proxy. */
export async function rewriteForProxy(config: McpConfig, proxyConfig: ProxyConfig, backupDir: string): Promise<RewriteResult> {
  const backup = ensureBackup(config, backupDir);
  if (!backup.ok) return { success: false, error: backup.error, rewrittenServers: [] };
  const { edits, rewrittenServers } = collectProxyEdits(config.servers, proxyConfig);
  try {
    const written = writeEdits(config.filePath, config.text, edits);
    return {
      success: true,
      ...(backup.backupPath !== undefined ? { backupPath: backup.backupPath } : {}),
      writtenHash: hashText(written),
      rewrittenServers,
    };
  } catch (err) {
    if (backup.backupPath && !(err instanceof ChangedOnDiskError)) fs.copyFileSync(backup.backupPath, config.filePath);
    return { success: false, error: `Failed to write config: ${errorText(err)}`, rewrittenServers: [] };
  }
}

/**
 * Put back one file a session rewrote.
 *
 * If the file still holds exactly what the session wrote, the backup is copied
 * over it. Otherwise someone edited it while monitoring was on: its proxy
 * entries are unwrapped in place and the edit is kept. Either way, entries
 * that belong to another running window are left alone.
 */
export function restoreSessionFile(file: SessionFile, ownedByLiveWindow: LiveOwnerCheck): RestoreOutcome {
  if (!fs.existsSync(file.path)) return { path: file.path, status: "missing" };
  try {
    const current = fs.readFileSync(file.path, "utf-8");
    if (hashText(current) === file.writtenHash && file.backupPath && fs.existsSync(file.backupPath)) {
      const backup = fs.readFileSync(file.backupPath, "utf-8");
      fs.writeFileSync(file.path, backup, "utf-8");
      // A backup taken while an earlier session's entries were still in the file holds them too.
      if (backupContainsProxyLayer(backup)) unwrapFile(file, ownedByLiveWindow);
      return { path: file.path, status: "restored" };
    }
    return unwrapFile(file, ownedByLiveWindow);
  } catch (err) {
    return { path: file.path, status: "failed", detail: errorText(err) };
  }
}

/**
 * Unwrap proxy entries left in `config` by a window that is no longer running
 * (or by a version before 0.2, which kept no session journal).
 */
export function unwrapLeftovers(config: McpConfig, ownedByLiveWindow: LiveOwnerCheck): RestoreOutcome {
  const { edits, unwrapped } = planUnwrap(config.servers, (ipc) => !ownedByLiveWindow(ipc));
  if (unwrapped.length === 0) return { path: config.filePath, status: "unchanged" };
  try {
    writeEdits(config.filePath, config.text, edits);
    return { path: config.filePath, status: "unwrapped", detail: unwrapped.join(", ") };
  } catch (err) {
    return { path: config.filePath, status: "failed", detail: errorText(err) };
  }
}

function unwrapFile(file: SessionFile, ownedByLiveWindow: LiveOwnerCheck): RestoreOutcome {
  const problems: ConfigProblem[] = [];
  const config = readConfigAt(
    { source: file.source, scope: "workspace", filePath: file.path, label: file.path, serverMaps: serverMapsFor(file.source) },
    problems
  );
  if (!config) {
    return problems.length > 0
      ? { path: file.path, status: "failed", detail: problems[0]?.reason ?? "Unknown error" }
      : { path: file.path, status: "unchanged" };
  }
  return unwrapLeftovers(config, ownedByLiveWindow);
}

// Internal helpers

class ChangedOnDiskError extends Error {
  constructor(filePath: string) {
    super(`${filePath} changed on disk since it was read; it was left as it is`);
  }
}

/** Build the config entry that launches the proxy in place of `server`. */
function buildProxyEntry(server: McpServerConfig, proxyConfig: ProxyConfig): Record<string, unknown> {
  const original = unwrapProxiedServer(server.command as string, server.args ?? []);
  const passthrough =
    typeof server.raw === "object" && server.raw !== null ? (server.raw as Record<string, unknown>) : {};

  return {
    ...passthrough,
    command: "node",
    args: [
      proxyConfig.proxyScriptPath,
      "--server", server.name,
      "--ipc", proxyConfig.ipcSocketPath,
      "--", original.command, ...original.args,
    ],
    env: server.env,
    [ORIGINAL_MARKER]: { command: original.command, args: original.args },
  };
}

/**
 * Apply `edits` to `expectedText` and write the result, but only if the file
 * still holds `expectedText`: another program (or the user) may have saved it
 * since it was read, and that change must not be overwritten.
 */
function writeEdits(filePath: string, expectedText: string, edits: readonly JsoncEdit[]): string {
  if (readBoundedUtf8(filePath, MAX_CONFIG_BYTES) !== expectedText) throw new ChangedOnDiskError(filePath);
  if (edits.length === 0) return expectedText;
  const text = applyEdits(expectedText, edits);
  fs.writeFileSync(filePath, text, "utf-8");
  return text;
}
