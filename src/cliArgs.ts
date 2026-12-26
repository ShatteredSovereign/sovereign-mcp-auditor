/**
 * @file cliArgs.ts
 * @description Parse the CLI's command line. Pure, so every form is tested.
 *
 *   sovereign-mcp-auditor scan [--workspace <dir>] [--format text|json|sarif] [--fail-on <level>]
 *                              [--sarif-root <dir>] [--json] [--no-global]
 *   sovereign-mcp-auditor --help | help | --version
 *   sovereign-mcp-auditor audit-log ...  (handled in cli.ts; see auditLogCli.ts)
 *   sovereign-mcp-auditor feedback ...   (handled in cli.ts; see feedbackCli.ts)
 *
 * Help and version succeed only when every argument belongs to that request.
 * An unknown or extra flag is a usage error, including after --help/--version.
 */

export const FORMATS = ["text", "json", "sarif"] as const;
export type OutputFormat = (typeof FORMATS)[number];

/** The lowest risk level that makes `scan` exit 1. `none` never does. */
export const FAIL_LEVELS = ["critical", "high", "medium", "none"] as const;
export type FailOn = (typeof FAIL_LEVELS)[number];

export type CliCommand =
  | {
      readonly kind: "scan";
      readonly workspace?: string;
      readonly format: OutputFormat;
      readonly failOn: FailOn;
      /** Folder SARIF file paths are relative to; the workspace when absent. */
      readonly sarifRoot?: string;
      readonly includeGlobal: boolean;
    }
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "error"; readonly message: string };

export const USAGE = `Usage: sovereign-mcp-auditor scan [--workspace <dir>] [--format text|json|sarif] [--fail-on <level>] [--no-global]

Finds the MCP server configs of Grok Build, VS Code, Claude Desktop, Claude Code,
Windsurf, Devin, OpenClaw and Hermes Agent, and statically scans each local
server's source for risky capabilities. Read-only: it never writes a file.

Options:
  --workspace <dir>   Project folder whose workspace configs to read (default: current folder)
  --format <format>   text (default), json, or sarif (SARIF 2.1.0, for GitHub code scanning and other viewers)
  --json              Same as --format json
  --fail-on <level>   Exit 1 at this risk level or worse: critical, high (default), medium or none
  --sarif-root <dir>  With --format sarif: the folder file paths are relative to (default: the workspace)
  --no-global         Read only the workspace's files, not user-level or system files
  -h, --help, help    Show this help
  -v, --version       Show the version

Exit codes: 0 nothing at or above --fail-on, 1 a finding at or above it,
2 usage error, 3 some config files could not be read.

sovereign-mcp-auditor audit-log <file-or-dir> [options]
  Read and filter a local JSONL audit log for incident review.
  Run sovereign-mcp-auditor audit-log --help for the options.

sovereign-mcp-auditor feedback [options]
  Report a bug or request a feature: drafts it, removes secrets and personal paths,
  and opens a pre-filled GitHub issue for you to review and submit.
  Run sovereign-mcp-auditor feedback --help for the options.

sovereign-mcp-auditor check-update [--json]
  Ask the npm registry once whether a newer version is published. Manual only:
  nothing checks for updates on its own, and no other command uses the network.`;

/** What the options collected so far; `parseScanOptions` fills it in. */
interface ScanDraft {
  workspace?: string;
  format?: OutputFormat;
  failOn?: FailOn;
  sarifRoot?: string;
  includeGlobal: boolean;
}

type Step = { error: string } | { next: number };

/** An option that takes a value: how to name it in messages and where the value goes. */
const VALUE_OPTIONS: Readonly<Record<string, { needs: string; set: (draft: ScanDraft, value: string) => string | undefined }>> = {
  "--workspace": {
    needs: "a folder",
    set: (d, v) => (d.workspace !== undefined ? "--workspace given twice" : void (d.workspace = v)),
  },
  "--sarif-root": {
    needs: "a folder",
    set: (d, v) => (d.sarifRoot !== undefined ? "--sarif-root given twice" : void (d.sarifRoot = v)),
  },
  "--format": {
    needs: `one of ${FORMATS.join(", ")}`,
    set: (d, v) => {
      if (!(FORMATS as readonly string[]).includes(v)) return `--format must be one of ${FORMATS.join(", ")}, not '${v}'`;
      return setFormat(d, v as OutputFormat);
    },
  },
  "--fail-on": {
    needs: `one of ${FAIL_LEVELS.join(", ")}`,
    set: (d, v) => {
      if (!(FAIL_LEVELS as readonly string[]).includes(v)) return `--fail-on must be one of ${FAIL_LEVELS.join(", ")}, not '${v}'`;
      return d.failOn !== undefined ? "--fail-on given twice" : void (d.failOn = v as FailOn);
    },
  },
};

/** `--json` and `--format` may repeat the same choice, never disagree. */
function setFormat(draft: ScanDraft, format: OutputFormat): string | undefined {
  if (draft.format !== undefined && draft.format !== format) return `conflicting output formats '${draft.format}' and '${format}'`;
  draft.format = format;
  return undefined;
}

function splitOptionArg(rest: readonly string[], i: number, arg: string): { name: string; value: string | undefined; inline: boolean } {
  const eq = arg.indexOf("=");
  const inline = eq !== -1;
  return { name: inline ? arg.slice(0, eq) : arg, value: inline ? arg.slice(eq + 1) : rest[i + 1], inline };
}

function parseValueOption(rest: readonly string[], i: number, arg: string, draft: ScanDraft): Step {
  const { name, value, inline } = splitOptionArg(rest, i, arg);
  const option = Object.prototype.hasOwnProperty.call(VALUE_OPTIONS, name) ? VALUE_OPTIONS[name] : undefined;
  if (!option) return { error: `unknown option '${arg}'` };
  if (!value || (!inline && value.startsWith("--"))) return { error: `${name} needs ${option.needs}` };
  const error = option.set(draft, value);
  return error ? { error } : { next: i + (inline ? 1 : 2) };
}

function parseOption(rest: readonly string[], i: number, draft: ScanDraft): Step {
  const arg = rest[i];
  if (arg === undefined) return { error: "missing argument" };
  if (arg === "--json") {
    const error = setFormat(draft, "json");
    return error ? { error } : { next: i + 1 };
  }
  if (arg === "--no-global") {
    draft.includeGlobal = false;
    return { next: i + 1 };
  }
  return parseValueOption(rest, i, arg, draft);
}

function finalizeScanDraft(draft: ScanDraft): CliCommand {
  const format = draft.format ?? "text";
  if (draft.sarifRoot !== undefined && format !== "sarif") return { kind: "error", message: "--sarif-root only applies to --format sarif" };
  return {
    kind: "scan",
    ...(draft.workspace !== undefined ? { workspace: draft.workspace } : {}),
    format,
    failOn: draft.failOn ?? "high",
    ...(draft.sarifRoot !== undefined ? { sarifRoot: draft.sarifRoot } : {}),
    includeGlobal: draft.includeGlobal,
  };
}

function parseScanOptions(rest: readonly string[]): CliCommand {
  const draft: ScanDraft = { includeGlobal: true };
  for (let i = 0; i < rest.length; ) {
    const step = parseOption(rest, i, draft);
    if ("error" in step) return { kind: "error", message: step.error };
    i = step.next;
  }
  return finalizeScanDraft(draft);
}

function isHelpFlag(arg: string): boolean {
  return arg === "-h" || arg === "--help";
}

function isVersionFlag(arg: string): boolean {
  return arg === "-v" || arg === "--version";
}

function extraArgMessage(arg: string): string {
  return arg.startsWith("-") ? `unknown option '${arg}'` : `unexpected argument '${arg}'`;
}

/** Help is `--help`/`-h`/`help`, or `scan` followed only by help flags. */
function parseHelpRequest(argv: readonly string[]): CliCommand | undefined {
  if (!argv.some(isHelpFlag) && argv[0] !== "help") return undefined;
  const extra = argv.find((arg, i) => !isHelpFlag(arg) && !(i === 0 && (arg === "help" || arg === "scan")));
  return extra === undefined ? { kind: "help" } : { kind: "error", message: extraArgMessage(extra) };
}

function parseVersionRequest(argv: readonly string[]): CliCommand | undefined {
  if (!argv.some(isVersionFlag)) return undefined;
  const extra = argv.find((arg) => !isVersionFlag(arg));
  return extra === undefined ? { kind: "version" } : { kind: "error", message: extraArgMessage(extra) };
}

function parseMetaRequest(argv: readonly string[]): CliCommand | undefined {
  const help = parseHelpRequest(argv);
  const version = parseVersionRequest(argv);
  if (help !== undefined && version !== undefined) return { kind: "error", message: "cannot combine --help and --version" };
  return help ?? version;
}

/** Parse `argv` (without the node and script paths). */
export function parseCliArgs(argv: readonly string[]): CliCommand {
  // No command is a usage error (exit 2, usage on stderr), like any other bad command line.
  if (argv.length === 0) return { kind: "error", message: "no command given" };
  const meta = parseMetaRequest(argv);
  if (meta !== undefined) return meta;
  const [command, ...rest] = argv;
  if (command !== "scan") return { kind: "error", message: `unknown command '${command}'` };
  return parseScanOptions(rest);
}
