/**
 * @file scan.ts
 * @description One read-only static scan of a machine's MCP setup: discover
 * every config (configDiscovery.ts), scan each local server's source
 * (serverAudit.ts) and return a report that holds no secrets. The CLI is a
 * thin shell around {@link runScan}; formatting lives in scanReport.ts.
 *
 * What a report never contains: environment values, command arguments,
 * headers, or URL credentials and query strings, since any of them may hold
 * a token. Code snippets of hardcoded-credential findings are dropped too.
 */

import { discoverMcpConfigs, type DiscoveryOptions, type Host, currentHost } from "./configDiscovery";
import { sourceInfo, type ConfigScope } from "./configSources";
import { auditServer, redactUrl } from "./serverAudit";
import { createSourceScanner, type SourceScanner } from "./sourceScanner";
import type { McpServerConfig } from "./configFile";
import { findHidden } from "./hiddenText";
import type { StaticAnalysisResult, StaticFinding } from "./staticAnalyzer";

export type RiskLevel = StaticAnalysisResult["riskLevel"];

/** Static-scan result for one configured MCP server. */
export interface ScannedServer {
  readonly name: string;
  /** Hidden or look-alike characters in the name (hiddenText.ts kinds), e.g. `mixed-script` for a Cyrillic letter in a Latin word. */
  readonly nameFlags: readonly string[];
  readonly transport: string;
  /** The program that starts a stdio server (its arguments are left out), or the URL of a remote one without credentials or query. */
  readonly target: string;
  readonly riskLevel: RiskLevel;
  readonly summary: string;
  /** The file or folder scanned, when one was. */
  readonly sourcePath?: string;
  readonly findings: readonly StaticFinding[];
}

/** Static-scan results grouped under one discovered MCP config file. */
export interface ScannedConfig {
  readonly harness: string;
  readonly label: string;
  readonly filePath: string;
  readonly scope: ConfigScope;
  readonly servers: readonly ScannedServer[];
}

/** Complete read-only static scan report across all discovered MCP configs. */
export interface ScanReport {
  readonly workspace?: string;
  readonly searched: readonly { readonly harness: string; readonly label: string; readonly filePath: string }[];
  readonly configs: readonly ScannedConfig[];
  readonly problems: readonly { readonly filePath: string; readonly reason: string }[];
  readonly counts: Readonly<Record<RiskLevel, number>>;
}

/** Options controlling MCP config discovery and static scanning. */
export interface ScanOptions extends DiscoveryOptions {
  readonly host?: Host;
  /** Where server sources are scanned. Default: a worker thread with a deadline per server, closed when the scan ends. */
  readonly scanner?: SourceScanner;
}

const REDACTED_CATEGORIES = new Set(["hardcoded-credential"]);

function safeFinding(finding: StaticFinding): StaticFinding {
  return REDACTED_CATEGORIES.has(finding.category) ? { ...finding, snippet: "[redacted]" } : finding;
}

/** Discover and scan. Read-only: nothing on disk is written. */
function toScannedServer(server: McpServerConfig, result: StaticAnalysisResult): ScannedServer {
  return {
    name: server.name,
    nameFlags: findHidden(server.name).map((f) => f.kind),
    transport: server.transport,
    target: server.command ?? (server.url ? redactUrl(server.url) : ""),
    riskLevel: result.riskLevel,
    summary: result.scanned ? result.summary : `Not scanned: ${result.reason ?? "unknown reason"}.`,
    ...(result.scanned && result.sourcePath !== undefined ? { sourcePath: result.sourcePath } : {}),
    findings: result.findings.map(safeFinding),
  };
}

async function scanConfigFile(
  config: { harness: string; label: string; filePath: string; scope: ConfigScope; servers: readonly McpServerConfig[] },
  audit: (server: McpServerConfig, scope: ConfigScope) => Promise<StaticAnalysisResult>,
  counts: Record<RiskLevel, number>,
): Promise<ScannedConfig> {
  const servers: ScannedServer[] = [];
  for (const server of config.servers) {
    const result = await audit(server, config.scope);
    counts[result.riskLevel] += 1;
    servers.push(toScannedServer(server, result));
  }
  return { harness: config.harness, label: config.label, filePath: config.filePath, scope: config.scope, servers };
}

/** Discover MCP configs and run a read-only static scan of every configured server. */
export async function runScan(options: ScanOptions): Promise<ScanReport> {
  const host = options.host ?? currentHost();
  const discovery = discoverMcpConfigs(options, host);
  const counts: Record<RiskLevel, number> = { critical: 0, high: 0, medium: 0, clean: 0, "not-scanned": 0 };
  const context = { ...(options.workspaceRoot !== undefined ? { workspaceRoot: options.workspaceRoot } : {}), platform: host.platform, confineWorkspaceSources: true };
  const scanner = options.scanner ?? createSourceScanner();
  const audit = makeCachedAuditor(context, scanner);

  const configs: ScannedConfig[] = [];
  try {
    for (const config of discovery.configs) configs.push(await scanConfigFile(config, audit, counts));
  } finally {
    if (!options.scanner) await scanner.close();
  }

  return {
    ...(options.workspaceRoot !== undefined ? { workspace: options.workspaceRoot } : {}),
    searched: discovery.searched.map((l) => ({ harness: sourceInfo(l.source).harness, label: l.label, filePath: l.filePath })),
    configs,
    problems: discovery.problems,
    counts,
  };
}

function makeCachedAuditor(context: { workspaceRoot?: string; platform: NodeJS.Platform; confineWorkspaceSources: boolean }, scanner: SourceScanner): (server: McpServerConfig, scope: ConfigScope) => Promise<StaticAnalysisResult> {
  const cache = new Map<string, Promise<StaticAnalysisResult>>();
  return async (server, scope) => {
    const key = JSON.stringify([scope, server.transport, server.command, server.args, server.url, (server.raw as Record<string, unknown>)?.["cwd"]]);
    const pending = cache.get(key) ?? auditServer(server, scope, context, scanner);
    cache.set(key, pending);
    return { ...(await pending), serverName: server.name };
  };
}
