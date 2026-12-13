#!/usr/bin/env node
/**
 * @file cli.ts
 * @description `sovereign-mcp-auditor` command line: a read-only static scan
 * of every MCP config this machine's AI tools use, with no VS Code
 * dependency. Run from a clone: `npm ci && npm run build && node out/cli.js scan`.
 *
 * Parsing is in cliArgs.ts, the scan in scan.ts, output and exit codes in
 * scanReport.ts; this file only wires them to the process.
 */

import * as fs from "fs";
import * as path from "path";
import { parseCliArgs, USAGE } from "./cliArgs";
import type { Host } from "./configDiscovery";
import { feedbackMain, realProcess } from "./feedbackSystem";
import { runScan } from "./scan";
import type { SourceScanner } from "./sourceScanner";
import { EXIT_OK, EXIT_USAGE, exitCodeFor, formatJson, formatText } from "./scanReport";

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

/** Run the CLI and return the exit code. Never rejects. */
export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  if (argv[0] === "feedback") {
    const run = io.feedback ?? ((args) => feedbackMain(args, packageInfo(), "node out/cli.js", undefined, realProcess()));
    return run(argv.slice(1));
  }
  const command = parseCliArgs(argv);
  if (command.kind === "error") {
    io.stderr(`sovereign-mcp-auditor: ${command.message}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (command.kind !== "scan") {
    io.stdout(command.kind === "help" ? USAGE : version());
    return EXIT_OK;
  }

  const workspace = path.resolve(io.cwd, command.workspace ?? ".");
  try {
    if (!fs.statSync(workspace).isDirectory()) throw new Error("not a folder");
  } catch {
    io.stderr(`sovereign-mcp-auditor: --workspace ${workspace} is not a folder`);
    return EXIT_USAGE;
  }
  try {
    const report = await runScan({ workspaceRoot: workspace, includeGlobal: command.includeGlobal, host: io.host, scanner: io.scanner });
    io.stdout(command.json ? formatJson(report) : formatText(report));
    return exitCodeFor(report);
  } catch (err) {
    io.stderr(`sovereign-mcp-auditor: scan failed: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT_USAGE;
  }
}

if (require.main === module) {
  void main(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    cwd: process.cwd(),
  }).then((code) => {
    process.exitCode = code;
  });
}
