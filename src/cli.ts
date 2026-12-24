#!/usr/bin/env node
/**
 * @file cli.ts
 * @description `sovereign-mcp-auditor` command line: a read-only static scan
 * of every MCP config this machine's AI tools use, with no VS Code
 * dependency. Run from a clone: `npm ci && npm run build && node out/cli.js scan`.
 *
 * Parsing is in cliArgs.ts, the scan in scan.ts, text/JSON output and exit
 * codes in scanReport.ts, SARIF in sarif.ts; this file only wires them to the
 * process.
 */

import * as fs from "fs";
import * as path from "path";
import { runAuditLogCli } from "./auditLogCli";
import { emitBuildAgeHint, handleUpdateCommand, type UpdateCommandOptions } from "./cliUpdateCommand";
import { parseCliArgs, USAGE, type CliCommand } from "./cliArgs";
import { processTerminalFacts, showStarLinks, STAR_LINKS_HELP, type TerminalFacts } from "./cliStarLinks";
import type { Host } from "./configDiscovery";
import { feedbackMain, realProcess } from "./feedbackSystem";
import { currentHost } from "./configDiscovery";
import { runScan, type ScanReport } from "./scan";
import { formatSarif } from "./sarif";
import type { SourceScanner } from "./sourceScanner";
import { EXIT_OK, EXIT_USAGE, exitCodeFor, formatJson, formatText } from "./scanReport";

/** Injectable I/O and host hooks for the CLI entry point. */
export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly cwd: string;
  /** The machine to scan; defaults to this process's. */
  readonly host?: Host;
  /** Where sources are scanned; defaults to a worker thread with a deadline (sourceScanner.ts). */
  readonly scanner?: SourceScanner;
  /** Runs the feedback command with the arguments after the word feedback; defaults to the real terminal, browser and gh (feedbackSystem.ts). */
  readonly feedback?: (args: readonly string[]) => Promise<number>;
  /** HTTP client and time limit for check-update; defaults to the built-in fetch. */
  readonly update?: UpdateCommandOptions;
  /** Terminal and CI facts that decide whether interactive --help adds the Star/Feedback links; defaults to this process (cliStarLinks.ts). */
  readonly terminal?: (argv: readonly string[]) => TerminalFacts;
}

/** The package's name and version, or placeholders when package.json is not next to out/. */
function packageInfo(): { name: string; version: string } {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf-8")) as { name?: unknown; version?: unknown };
    return {
      name: typeof manifest.name === "string" ? manifest.name : "sovereign-mcp-auditor",
      version: typeof manifest.version === "string" ? manifest.version : "unknown",
    };
  } catch {
    return { name: "sovereign-mcp-auditor", version: "unknown" }; // A copied out/ folder without its package.json still runs.
  }
}

function version(): string {
  return packageInfo().version;
}

function isFolder(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false; // Missing or unreadable is "not a folder" to the user.
  }
}

type ScanCommand = Extract<CliCommand, { kind: "scan" }>;

function render(command: ScanCommand, report: ScanReport, workspace: string, io: CliIo): string {
  if (command.format === "json") return formatJson(report, command.failOn);
  if (command.format === "sarif") return formatSarif(report, { root: path.resolve(io.cwd, command.sarifRoot ?? workspace), toolVersion: version() });
  return formatText(report);
}

/** Run the CLI and return the exit code. Never rejects. */
async function dispatchSubcommand(argv: readonly string[], io: CliIo): Promise<number | null> {
  if (argv[0] === "feedback") {
    const run = io.feedback ?? ((args) => feedbackMain(args, { pkg: packageInfo(), command: "sovereign-mcp-auditor" }, realProcess()));
    return run(argv.slice(1));
  }
  if (argv[0] === "check-update" || argv[0] === "update") {
    return handleUpdateCommand(argv[0], argv.slice(1), { pkg: packageInfo(), io: { out: (text) => io.stdout(text.replace(/\n$/, "")), err: (text) => io.stderr(text.replace(/\n$/, "")) }, options: { ...(process.argv[1] !== undefined ? { scriptPath: process.argv[1] } : {}), env: process.env, ...io.update, command: "sovereign-mcp-auditor" } });
  }
  if (argv[0] === "audit-log") return runAuditLogCli(argv.slice(1), io);
  return null;
}

function handleInfoCommand(kind: "help" | "version", argv: readonly string[], io: CliIo): number {
  if (kind === "version") { io.stdout(version()); return EXIT_OK; }
  const facts = (io.terminal ?? processTerminalFacts)(argv);
  io.stdout(showStarLinks(facts) ? USAGE + STAR_LINKS_HELP : USAGE);
  return EXIT_OK;
}

function validateScanDirs(command: ScanCommand, io: CliIo): string | null {
  const workspace = path.resolve(io.cwd, command.workspace ?? ".");
  if (!isFolder(workspace)) { io.stderr(`sovereign-mcp-auditor: --workspace ${workspace} is not a folder`); return null; }
  const sarifRoot = command.sarifRoot === undefined ? undefined : path.resolve(io.cwd, command.sarifRoot);
  if (sarifRoot !== undefined && !isFolder(sarifRoot)) { io.stderr(`sovereign-mcp-auditor: --sarif-root ${sarifRoot} is not a folder`); return null; }
  return workspace;
}

async function executeScanCommand(command: ScanCommand, io: CliIo): Promise<number> {
  const workspace = validateScanDirs(command, io);
  if (!workspace) return EXIT_USAGE;
  try {
    const report = await runScan({ workspaceRoot: workspace, includeGlobal: command.includeGlobal, host: io.host ?? currentHost(process.env), ...(io.scanner ? { scanner: io.scanner } : {}) });
    io.stdout(render(command, report, workspace, io));
    return exitCodeFor(report, command.failOn);
  } catch (err) {
    io.stderr(`sovereign-mcp-auditor: scan failed: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT_USAGE;
  }
}

/** Execute the `sovereign-mcp-auditor` CLI and return its process exit code. */
export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  const sub = await dispatchSubcommand(argv, io);
  if (sub !== null) return sub;
  const command = parseCliArgs(argv);
  if (command.kind === "error") { io.stderr(`sovereign-mcp-auditor: ${command.message}\n\n${USAGE}`); return EXIT_USAGE; }
  if (command.kind !== "scan") return handleInfoCommand(command.kind, argv, io);
  return executeScanCommand(command, io);
}

if (require.main === module) {
  void main(process.argv.slice(2), { stdout: (text) => process.stdout.write(`${text}\n`), stderr: (text) => process.stderr.write(`${text}\n`), cwd: process.cwd() })
    .then((code) => { emitBuildAgeHint(process.argv.slice(2), packageInfo()); process.exitCode = code; });
}
