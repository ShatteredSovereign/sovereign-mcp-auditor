/**
 * @file cliStarLinks.ts
 * @description Star and feedback links for the command line, shown only to a
 * person reading help or a feedback draft in a terminal.
 *
 * Silence invariant: the links are added only when standard output is a
 * terminal, standard input is a terminal, no CI variable is set, and the
 * command line does not ask for JSON or SARIF. Pipes, CI, `--json`, `--format
 * json|sarif` and programmatic callers therefore see exactly the output they
 * saw before. The links are plain text; nothing is contacted.
 */

export const REPOSITORY_URL = "https://github.com/ShatteredSovereign/sovereign-mcp-auditor";
export const ISSUES_URL = REPOSITORY_URL + "/issues";

/** Lines appended to interactive help. */
export const STAR_LINKS_HELP =
  "\n\nEnjoying sovereign-mcp-auditor?\n" +
  "  Star it on GitHub: " + REPOSITORY_URL + "\n" +
  "  Send feedback:     sovereign-mcp-auditor feedback  (" + ISSUES_URL + ")";

/** Lines appended after an interactive feedback draft. */
export const STAR_LINKS_FEEDBACK =
  "\nIf sovereign-mcp-auditor is useful, a star helps others find it: " + REPOSITORY_URL + "\n";

/** What the decision needs to know about the process and the command line. */
export interface TerminalFacts {
  readonly stdoutIsTty: boolean;
  readonly stdinIsTty: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly argv: readonly string[];
}

/** Environment variables that CI systems set. Any non-empty value other than "false" or "0" counts. */
const CI_VARIABLES = ["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "TF_BUILD"] as const;

function isCi(env: TerminalFacts["env"]): boolean {
  return CI_VARIABLES.some((name) => {
    const value = env[name];
    return value !== undefined && value !== "" && value.toLowerCase() !== "false" && value !== "0";
  });
}

/** True when the command line asks for machine-readable output. */
function wantsMachineOutput(argv: readonly string[]): boolean {
  return argv.some((arg, i) => {
    if (arg === "--json" || arg.startsWith("--json=")) return true;
    if (arg === "--format") return argv[i + 1] === "json" || argv[i + 1] === "sarif";
    return arg === "--format=json" || arg === "--format=sarif";
  });
}

/** Whether the Star/Feedback links may be shown. */
export function showStarLinks(facts: TerminalFacts): boolean {
  return facts.stdoutIsTty && facts.stdinIsTty && !isCi(facts.env) && !wantsMachineOutput(facts.argv);
}

/** The running process's facts for `argv`. */
export function processTerminalFacts(argv: readonly string[]): TerminalFacts {
  return {
    stdoutIsTty: process.stdout.isTTY === true,
    stdinIsTty: process.stdin.isTTY === true,
    env: process.env,
    argv,
  };
}
