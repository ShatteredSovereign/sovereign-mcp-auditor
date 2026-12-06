/**
 * proxySpawn.js — Sovereign MCP Auditor
 *
 * Work out how to start an MCP server command so it behaves the same as when
 * an AI tool starts it directly. Shipped next to mcpProxy.js (plain
 * JavaScript, Node built-ins only).
 *
 * On Windows, most MCP launchers (`npx`, `npm`, `pnpm`, `uvx`, ...) are `.cmd`
 * shims. Node cannot spawn a `.cmd` or `.bat` file without a shell (it fails
 * with ENOENT for a bare `npx`, and with EINVAL for `npx.cmd` since the
 * CVE-2024-27980 fix), so those run through `cmd.exe /d /s /c` with every
 * argument quoted and its metacharacters escaped. This follows the approach of
 * the cross-spawn package. Executables found on PATH run directly.
 */

"use strict";

const fs = require("fs");
const path = require("path");

/** cmd.exe metacharacters that must be caret-escaped. */
const META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

/** Shims inside node_modules/.bin re-parse their arguments, so they need a second round of escaping. */
const CMD_SHIM_IN_BIN = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i;

/**
 * Quote one argument for `cmd.exe /s /c "..."`, using the rules the Microsoft
 * C runtime uses to split a command line, then escape cmd.exe metacharacters.
 *
 * @param {string} arg
 * @param {boolean} doubleEscape
 * @returns {string}
 */
function escapeWindowsArgument(arg, doubleEscape) {
  let quoted = `"${escapeCrtQuotes(String(arg))}"`;
  quoted = caretEscape(quoted);
  if (doubleEscape) quoted = caretEscape(quoted);
  return quoted;
}

/**
 * Backslashes before a double quote are doubled and the quote is escaped;
 * backslashes at the end are doubled so they do not escape the closing quote.
 * One pass, because the regex form (`/(\\*)"/g`, `/(\\*)$/`) re-reads every run
 * of backslashes from each of its positions: 50,000 of them took over a second.
 *
 * @param {string} arg
 * @returns {string}
 */
function escapeCrtQuotes(arg) {
  let out = "";
  let slashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      slashes += 1;
      continue;
    }
    out += ch === '"' ? `${"\\".repeat(slashes * 2)}\\"` : `${"\\".repeat(slashes)}${ch}`;
    slashes = 0;
  }
  return out + "\\".repeat(slashes * 2);
}

/**
 * Escape the command itself for cmd.exe.
 *
 * @param {string} command
 * @returns {string}
 */
function escapeWindowsCommand(command) {
  return caretEscape(command);
}

/**
 * Put a caret before every cmd.exe metacharacter.
 *
 * @param {string} text
 * @returns {string}
 */
function caretEscape(text) {
  return text.replace(META_CHARS, (char) => `^${char}`);
}

/**
 * Find `command` the way cmd.exe would: as given when it has a directory part,
 * otherwise in the current directory and then on PATH, trying each PATHEXT
 * extension when it has none.
 *
 * @param {string} command
 * @param {{ env: NodeJS.ProcessEnv, cwd: string, exists: (file: string) => boolean }} context
 * @returns {string | undefined} the resolved file, or undefined when it is not found
 */
function resolveWindowsCommand(command, context) {
  const env = context.env;
  const pathValue = env.PATH ?? env.Path ?? env.path ?? "";
  const extensions = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim())
    .filter(Boolean);
  const hasExtension = path.win32.extname(command) !== "";
  const candidatesFor = (base) => (hasExtension ? [base] : extensions.map((ext) => base + ext.toLowerCase()));

  const hasDirectory = /[\\/]/.test(command) || path.win32.isAbsolute(command);
  const directories = hasDirectory
    ? [""]
    : [context.cwd, ...pathValue.split(";").map((dir) => dir.trim().replace(/^"|"$/g, "")).filter(Boolean)];

  for (const directory of directories) {
    const base = directory === "" ? path.win32.resolve(context.cwd, command) : path.win32.join(directory, command);
    for (const candidate of candidatesFor(base)) {
      if (context.exists(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Decide what to pass to `child_process.spawn` to start `command args`.
 *
 * @param {string} command the server command from the MCP config
 * @param {string[]} args its arguments
 * @param {{ platform?: string, env?: NodeJS.ProcessEnv, cwd?: string, exists?: (file: string) => boolean }} [options]
 * @returns {{ file: string, args: string[], windowsVerbatimArguments: boolean }}
 */
function resolveSpawn(command, args, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return { file: command, args: [...args], windowsVerbatimArguments: false };

  const env = options.env ?? process.env;
  const resolved = resolveWindowsCommand(command, {
    env,
    cwd: options.cwd ?? process.cwd(),
    exists: options.exists ?? ((file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    }),
  });

  if (resolved && /\.(exe|com)$/i.test(resolved)) {
    return { file: resolved, args: [...args], windowsVerbatimArguments: false };
  }

  // A .cmd/.bat shim, or a name cmd.exe may still resolve (e.g. a doskey or a
  // file type association): run it through cmd.exe, as a shell would.
  const target = resolved ?? command;
  const doubleEscape = CMD_SHIM_IN_BIN.test(target);
  const line = [
    escapeWindowsCommand(path.win32.normalize(target)),
    ...args.map((arg) => escapeWindowsArgument(arg, doubleEscape)),
  ].join(" ");
  return {
    file: env.ComSpec ?? env.COMSPEC ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

module.exports = { resolveSpawn, resolveWindowsCommand, escapeWindowsArgument };
