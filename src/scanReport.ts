/**
 * @file scanReport.ts
 * @description How the CLI shows a {@link ScanReport}: plain text for people,
 * JSON for tools, and the process exit code.
 *
 * Exit codes (the contract scripts and CI rely on):
 * - 0: scan finished; no server's source has a finding at or above `--fail-on`
 *   (default `high`: nothing critical or high)
 * - 1: at least one server's source has a finding at or above `--fail-on`
 * - 2: the command line was wrong, or the scan could not run
 * - 3: nothing at or above `--fail-on`, but some config files could not be read
 *
 * Every string from a config or a scanned file goes through `reveal`
 * (hiddenText.ts) before it reaches the terminal, so ANSI escapes, bidi
 * controls and invisible characters in a server name or path show as visible
 * markers instead of acting on the terminal.
 */

import * as path from "path";
import { reveal } from "./hiddenText";
import type { FailOn } from "./cliArgs";
import type { RiskLevel, ScanReport, ScannedServer } from "./scan";

export const EXIT_OK = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;
export const EXIT_UNREADABLE = 3;

/** Findings shown per server in text output; JSON has them all. */
const FINDINGS_SHOWN = 5;

const LABEL: Record<RiskLevel, string> = { critical: "CRITICAL", high: "HIGH", medium: "MEDIUM", clean: "clean", "not-scanned": "not scanned" };

/** The risk levels that fail a scan at each `--fail-on` setting. */
const FAILING_LEVELS: Readonly<Record<FailOn, readonly RiskLevel[]>> = {
  critical: ["critical"],
  high: ["critical", "high"],
  medium: ["critical", "high", "medium"],
  none: [],
};

/** Compute the CLI exit code for a scan report given the configured failure threshold. */
export function exitCodeFor(report: ScanReport, failOn: FailOn = "high"): number {
  if (FAILING_LEVELS[failOn].some((level) => report.counts[level] > 0)) return EXIT_FINDINGS;
  if (report.problems.length > 0) return EXIT_UNREADABLE;
  return EXIT_OK;
}

/** Format a static scan report as pretty-printed JSON. */
export function formatJson(report: ScanReport, failOn: FailOn = "high"): string {
  return JSON.stringify({ tool: "sovereign-mcp-auditor", kind: "static-scan", ...report, exitCode: exitCodeFor(report, failOn) }, null, 2);
}

function serverLines(server: ScannedServer, harness: string): string[] {
  const flags = server.nameFlags.length > 0 ? `  ⚠ name has ${server.nameFlags.join(", ")} characters` : "";
  const lines = [`  [${LABEL[server.riskLevel]}] ${reveal(server.name)}  (${harness}, ${server.transport})${flags}`];
  lines.push(`      ${server.transport === "stdio" ? "runs" : "connects to"}: ${reveal(server.target)}${server.sourcePath ? `  → scanned ${reveal(server.sourcePath)}` : ""}`);
  lines.push(`      ${reveal(server.summary)}`);
  for (const finding of server.findings.slice(0, FINDINGS_SHOWN)) {
    const where = finding.file ? `${reveal(path.basename(finding.file))}${finding.line ? `:${finding.line}` : ""}` : "";
    lines.push(`      - ${finding.severity} ${finding.category} ${where}${finding.snippet ? `  ${reveal(finding.snippet)}` : ""}`);
  }
  if (server.findings.length > FINDINGS_SHOWN) lines.push(`      - ...and ${server.findings.length - FINDINGS_SHOWN} more (use --json for all)`);
  return lines;
}

function formatProblemSection(problems: ScanReport["problems"]): string[] {
  if (problems.length === 0) return [];
  return ["", `Config files that could not be read (${problems.length}):`, ...problems.map((p) => `  ${reveal(p.filePath)}: ${reveal(p.reason)}`)];
}

function formatServerSection(configs: ScanReport["configs"], total: number): string[] {
  if (total === 0) return [];
  const lines = ["", `Servers (${total}):`];
  for (const config of configs) lines.push(...config.servers.flatMap((s) => serverLines(s, config.harness)));
  return lines;
}

/** Format a static scan report as human-readable terminal text. */
export function formatText(report: ScanReport): string {
  const out: string[] = ["Sovereign MCP Auditor: static scan (read-only)"];
  if (report.workspace) out.push(`Workspace: ${reveal(report.workspace)}`);
  out.push("");
  const servers = report.configs.reduce((n, c) => n + c.servers.length, 0);
  out.push(report.configs.length === 0 ? `No MCP config with servers found (looked in ${report.searched.length} places; --json lists them).` : `Config files with servers (${report.configs.length}):`);
  for (const config of report.configs) out.push(`  ${config.harness}: ${reveal(config.filePath)} (${config.servers.length} server${config.servers.length === 1 ? "" : "s"}, ${config.scope})`);
  out.push(...formatProblemSection(report.problems), ...formatServerSection(report.configs, servers));
  const c = report.counts;
  out.push("", `Summary: ${servers} server(s): ${c.critical} critical, ${c.high} high, ${c.medium} medium, ${c.clean} clean, ${c["not-scanned"]} not scanned.`);
  out.push("Pattern matching on source code points at lines worth reading; a clean result does not prove a server safe.");
  return out.join("\n");
}
