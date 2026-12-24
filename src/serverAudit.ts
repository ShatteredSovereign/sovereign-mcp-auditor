/**
 * @file serverAudit.ts
 * @description Static analysis of one configured server: work out where its
 * source is on disk from its command line (sourcePath.ts) and scan it
 * (staticAnalyzer.ts, through a {@link SourceScanner} so the scan runs off the
 * caller's thread). The extension and the CLI both call {@link auditServer};
 * neither repeats the steps.
 */

import type { McpServerConfig } from "./configFile";
import type { ConfigScope } from "./configSources";
import { pickSourcePath } from "./sourcePath";
import { notScanned, type StaticAnalysisResult } from "./staticAnalyzer";
import type { SourceScanner } from "./sourceScanner";
import { staysInside } from "./pathContainment";

/** Execution context passed to {@link auditServer}. */
export interface AuditContext {
  /** First workspace folder, for relative paths and `${workspaceFolder}`. */
  readonly workspaceRoot?: string;
  readonly platform: NodeJS.Platform;
  /**
   * When true, a server from a workspace file whose source lies outside the
   * workspace is not scanned. The CLI sets this: it may run in CI on an
   * untrusted pull request, whose config could otherwise point the scanner
   * (and the code snippets in its report) at files elsewhere on the runner.
   */
  readonly confineWorkspaceSources?: boolean;
}

/** Scan the source of `server`, which came from a file of `scope`. Remote and unscannable servers get a not-scanned result that says why. */
function nonStdioResult(server: McpServerConfig): StaticAnalysisResult {
  const where = server.url ? redactUrl(server.url) : "no command";
  const reason = server.transport === "unknown" ? "the transport is not one the auditor reads" : `a remote (${server.transport}) server has no local source`;
  return notScanned(server.name, where, reason);
}

function escapesWorkspace(sourcePath: string, scope: ConfigScope, context: AuditContext): boolean {
  return Boolean(context.confineWorkspaceSources && scope === "workspace" && context.workspaceRoot && !staysInside(sourcePath, context.workspaceRoot));
}

/** Resolve and statically scan one configured MCP server. */
export async function auditServer(server: McpServerConfig, scope: ConfigScope, context: AuditContext, scanner: SourceScanner): Promise<StaticAnalysisResult> {
  if (server.transport !== "stdio" || !server.command) return nonStdioResult(server);
  const pick = pickServerSource(server, context);
  const commandLine = [server.command, ...(server.args ?? [])].join(" ");
  if (pick.kind !== "path") return notScanned(server.name, commandLine, pick.reason);
  if (escapesWorkspace(pick.path, scope, context)) {
    return notScanned(server.name, pick.path, "a workspace config points outside the workspace, which the CLI does not follow");
  }
  return scanner.scan(server.name, pick.path);
}

/** A URL without credentials, query or fragment, safe to print. Non-URLs come back as a placeholder. */
export function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "(not a valid URL)";
  }
}

function pickServerSource(server: McpServerConfig, context: AuditContext) {
  const raw = (server.raw ?? {}) as Record<string, unknown>;
  const cwd = typeof raw["cwd"] === "string" ? raw["cwd"] : undefined;
  return pickSourcePath(server.command ?? "", server.args ?? [], {
    ...(cwd !== undefined ? { cwd } : {}),
    ...(context.workspaceRoot !== undefined ? { workspaceRoot: context.workspaceRoot } : {}),
    platform: context.platform,
  });
}
