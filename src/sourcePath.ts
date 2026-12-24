/**
 * @file sourcePath.ts
 * @description Work out which file or folder on disk holds a server's source,
 * from the command and arguments in its config, so static analysis scans the
 * server and not a flag, a package name or an unrelated argument.
 *
 * - `node server.js --port 3000` scans `server.js` (the first argument that is
 *   not an option), not `3000`.
 * - Values of options such as `node -r dotenv/config` or `python -W ignore` are skipped.
 * - `python -m pkg`, `node -e "..."`, `npx pkg`, `uvx pkg`, `docker run ...`
 *   are not scanned: the code is an installed or downloaded package, inline
 *   text, or inside a container. The result says so instead of guessing.
 * - A relative path is resolved against the entry's `cwd`, then the workspace.
 */

import * as path from "path";

export type SourcePick =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "none"; readonly reason: string };

/** Options for resolving an MCP server command's source file path. */
export interface PickOptions {
  /** The server entry's `cwd`, if it has one. */
  readonly cwd?: string;
  /** First workspace folder, used for relative paths and `${workspaceFolder}`. */
  readonly workspaceRoot?: string;
  readonly platform?: NodeJS.Platform;
}

/** Interpreters whose first non-option argument is the script, and their options that take a value. */
const INTERPRETERS: Record<string, { valueOptions: readonly string[]; inline: readonly string[]; module?: readonly string[]; subcommands?: readonly string[] }> = {
  node: { valueOptions: ["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "-C", "--conditions", "--inspect-port", "--title"], inline: ["-e", "--eval", "-p", "--print"] },
  python: { valueOptions: ["-W", "-X", "-Q"], inline: ["-c"], module: ["-m"] },
  deno: { valueOptions: ["--config", "-c", "--import-map", "--env-file", "--location", "--cert", "--lock"], inline: ["eval"], subcommands: ["run", "serve"] },
  bun: { valueOptions: ["--preload", "-r", "--cwd", "--env-file", "--tsconfig-override"], inline: ["-e", "--eval", "-p", "--print"], subcommands: ["run"] },
  tsx: { valueOptions: ["--tsconfig", "--require", "-r", "--import"], inline: ["-e", "--eval", "-p", "--print"] },
  "ts-node": { valueOptions: ["--project", "-P", "--require", "-r", "--compiler", "-C"], inline: ["-e", "--eval", "-p", "--print"] },
};
const PYTHON_NAMES = new Set(["python", "python3", "py", "pythonw"]);

/** Commands that fetch or run a package by name, or run a container: there is no local source to scan. */
const RUNNERS: Record<string, string> = {
  npx: "npx runs a package from the npm registry or cache",
  bunx: "bunx runs a package from the npm registry or cache",
  pnpx: "pnpx runs a package from the npm registry or cache",
  uvx: "uvx runs a package from PyPI",
  pipx: "pipx runs a package from PyPI",
  docker: "the server runs in a container",
  podman: "the server runs in a container",
};
const PACKAGE_MANAGERS = new Set(["pnpm", "yarn", "npm", "uv"]);

const SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".py", ".go", ".rs"]);

/** The command's name without directory or Windows extension, lower case: `C:\\x\\Node.EXE` → `node`. */
export function commandName(command: string): string {
  const base = command.split(/[\\/]/).pop() ?? command;
  return base.replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
}

function substitute(value: string, options: PickOptions): string {
  return options.workspaceRoot ? value.replace(/\$\{workspaceFolder\}/g, options.workspaceRoot) : value;
}

function resolveFrom(target: string, options: PickOptions): string {
  const p = options.platform === "win32" ? path.win32 : path.posix;
  if (p.isAbsolute(target)) return p.normalize(target);
  const base = options.cwd ? substitute(options.cwd, options) : options.workspaceRoot;
  if (base) return p.resolve(p.isAbsolute(base) ? base : p.join(options.workspaceRoot ?? "", base), target);
  return target;
}

/** The first argument that is not an option or an option's value, for interpreter `spec`. */
function classifySpecialArg(arg: string, nextArg: string | undefined, spec: (typeof INTERPRETERS)[string]): SourcePick | string | null {
  if (spec.inline.includes(arg)) return { kind: "none", reason: `the code is given inline (${arg})` };
  if (spec.module?.includes(arg)) return { kind: "none", reason: `runs the installed module ${JSON.stringify(nextArg ?? "")} (-m)` };
  if (arg === "--") return nextArg ?? { kind: "none", reason: "no script after --" };
  return null;
}

function matchScriptToken(arg: string, nextArg: string | undefined, spec: (typeof INTERPRETERS)[string]): SourcePick | string | null {
  return classifySpecialArg(arg, nextArg, spec) ?? (arg.startsWith("-") ? null : arg);
}

function scriptArgument(args: readonly string[], spec: (typeof INTERPRETERS)[string]): SourcePick | string {
  let i = spec.subcommands?.includes(args[0] ?? "") ? 1 : 0;
  while (i < args.length) {
    const arg = args[i] ?? "";
    const match = matchScriptToken(arg, args[i + 1], spec);
    if (match !== null) return match;
    i += spec.valueOptions.includes(arg) ? 2 : 1;
  }
  return { kind: "none", reason: "no script argument (it may read code from stdin)" };
}

/** Which file or folder to scan for a server started by `command args`. */
export function pickSourcePath(command: string, args: readonly string[], options: PickOptions = {}): SourcePick {
  const name = commandName(command);
  const runner = RUNNERS[name];
  if (runner) return { kind: "none", reason: `${runner}; its source is not on disk to scan` };
  if (PACKAGE_MANAGERS.has(name)) return { kind: "none", reason: `${name} ${args[0] ?? ""} runs a package or project script; its source is not resolved` };

  const spec = INTERPRETERS[PYTHON_NAMES.has(name) ? "python" : name];
  if (spec) {
    const picked = scriptArgument(args.map((a) => substitute(a, options)), spec);
    return typeof picked === "string" ? { kind: "path", path: resolveFrom(picked, options) } : picked;
  }

  const ext = path.extname(command).toLowerCase();
  if (SCRIPT_EXTENSIONS.has(ext)) return { kind: "path", path: resolveFrom(substitute(command, options), options) };
  return { kind: "none", reason: `${command} is a program, not a script; compiled code is not scanned` };
}
