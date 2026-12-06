/**
 * proxyArgs.js — Sovereign MCP Auditor
 *
 * Reads the proxy's command line. Current form:
 *
 *   node mcpProxy.js --server <name> --ipc <path> -- <command> [args...]
 *
 * The server's command and arguments follow `--` unchanged, so the editor can
 * still substitute `${workspaceFolder}` and `${input:...}` in them and Windows
 * paths need no escaping. Entries written by 0.1.x use
 * `--target <command> --args <json-array>`, which is still read.
 *
 * Options are read as pairs, so an option value that looks like an option
 * (a server named `--`, say) is never mistaken for one.
 *
 * unwrapProxy.ts has a TypeScript copy of this parser for the extension host;
 * proxyArgs.test.ts checks the two agree.
 */

"use strict";

/**
 * @param {readonly string[]} argv arguments after the script path
 * @returns {{ ok: true, server: string | undefined, ipc: string | undefined, command: string, args: string[] } | { ok: false, error: string }}
 */
function parseProxyArgs(argv) {
  const options = {};
  let i = 0;
  let rest = null;
  while (i < argv.length) {
    const flag = argv[i];
    if (flag === "--") {
      rest = argv.slice(i + 1);
      break;
    }
    if (!flag.startsWith("--") || i + 1 >= argv.length) {
      return { ok: false, error: `unexpected argument ${JSON.stringify(flag)}` };
    }
    options[flag.slice(2)] = argv[i + 1];
    i += 2;
  }

  let command;
  let args;
  if (rest !== null) {
    if (rest.length === 0) return { ok: false, error: "no server command after --" };
    command = rest[0];
    args = rest.slice(1);
  } else {
    if (typeof options.target !== "string") return { ok: false, error: "no server command (expected -- <command> [args...])" };
    command = options.target;
    try {
      args = JSON.parse(options.args === undefined ? "[]" : options.args);
    } catch {
      return { ok: false, error: "--args is not valid JSON" };
    }
    if (!Array.isArray(args) || args.some((item) => typeof item !== "string")) {
      return { ok: false, error: "--args is not a JSON array of strings" };
    }
  }
  return { ok: true, server: options.server, ipc: options.ipc, command, args };
}

module.exports = { parseProxyArgs };
