/**
 * @file cliArgs.ts
 * @description Parse the CLI's command line. Pure, so every form is tested.
 *
 *   sovereign-mcp-auditor scan [--workspace <dir>] [--json] [--no-global]
 *   sovereign-mcp-auditor --help | --version
 *   sovereign-mcp-auditor feedback ...   (handled in cli.ts; see feedbackCli.ts)
 */

export type CliCommand =
  | { readonly kind: "scan"; readonly workspace?: string; readonly json: boolean; readonly includeGlobal: boolean }
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "error"; readonly message: string };

export const USAGE = `Usage: sovereign-mcp-auditor scan [--workspace <dir>] [--json] [--no-global]

Finds the MCP server configs of Cursor, VS Code, Claude Desktop, Claude Code,
Windsurf, Devin, OpenClaw and Hermes Agent, and statically scans each local
server's source for risky capabilities. Read-only: it never writes a file.

Options:
  --workspace <dir>  Project folder whose workspace configs to read (default: current folder)
  --json             Print the report as JSON
  --no-global        Read only the workspace's files, not user-level or system files
  -h, --help         Show this help
  -v, --version      Show the version

Exit codes: 0 nothing critical or high, 1 critical or high finding,
2 usage error, 3 some config files could not be read.

sovereign-mcp-auditor feedback [options]
  Report a bug or request a feature: drafts it, removes secrets and personal paths,
  and opens a pre-filled GitHub issue for you to review and submit.
  Run sovereign-mcp-auditor feedback --help for the options.`;

/** Parse `argv` (without the node and script paths). */
export function parseCliArgs(argv: readonly string[]): CliCommand {
  if (argv.includes("-h") || argv.includes("--help")) return { kind: "help" };
  // No command is a usage error (exit 2, usage on stderr), like any other bad command line.
  if (argv.length === 0) return { kind: "error", message: "no command given" };
  if (argv.includes("-v") || argv.includes("--version")) return { kind: "version" };
  const [command, ...rest] = argv;
  if (command !== "scan") return { kind: "error", message: `unknown command '${command}'` };

  let workspace: string | undefined;
  let json = false;
  let includeGlobal = true;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--json") json = true;
    else if (arg === "--no-global") includeGlobal = false;
    else if (arg === "--workspace" || arg.startsWith("--workspace=")) {
      const value = arg === "--workspace" ? rest[++i] : arg.slice("--workspace=".length);
      if (!value || (arg === "--workspace" && value.startsWith("--"))) return { kind: "error", message: "--workspace needs a folder" };
      if (workspace !== undefined) return { kind: "error", message: "--workspace given twice" };
      workspace = value;
    } else return { kind: "error", message: `unknown option '${arg}'` };
  }
  return { kind: "scan", workspace, json, includeGlobal };
}
