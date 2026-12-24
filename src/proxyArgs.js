/**
 * proxyArgs.js — Sovereign MCP Auditor
 *
 * Reads the proxy's command line:
 *   node mcpProxy.js --server <name> --ipc <path> -- <command> [args...]
 * Legacy 0.1.x form (`--target <command> --args <json-array>`) is still read.
 */

"use strict";

function scanProxyFlags(argv) {
  const options = {};
  let i = 0;
  while (i < argv.length) {
    const flag = argv[i];
    if (flag === "--") return { ok: true, options, rest: argv.slice(i + 1) };
    if (!flag.startsWith("--") || i + 1 >= argv.length) {
      return { ok: false, error: `unexpected argument ${JSON.stringify(flag)}` };
    }
    options[flag.slice(2)] = argv[i + 1];
    i += 2;
  }
  return { ok: true, options, rest: null };
}

function resolveLegacyTarget(options) {
  if (typeof options.target !== "string") {
    return { ok: false, error: "no server command (expected -- <command> [args...])" };
  }
  let args;
  try {
    args = JSON.parse(options.args === undefined ? "[]" : options.args);
  } catch {
    return { ok: false, error: "--args is not valid JSON" };
  }
  if (!Array.isArray(args) || args.some((item) => typeof item !== "string")) {
    return { ok: false, error: "--args is not a JSON array of strings" };
  }
  return { ok: true, command: options.target, args };
}

/**
 * @param {readonly string[]} argv arguments after the script path
 * @returns {{ ok: true, server: string | undefined, ipc: string | undefined, command: string, args: string[] } | { ok: false, error: string }}
 */
function parseProxyArgs(argv) {
  const scanned = scanProxyFlags(argv);
  if (!scanned.ok) return scanned;
  if (scanned.rest !== null) {
    if (scanned.rest.length === 0) return { ok: false, error: "no server command after --" };
    return { ok: true, server: scanned.options.server, ipc: scanned.options.ipc, command: scanned.rest[0], args: scanned.rest.slice(1) };
  }
  const legacy = resolveLegacyTarget(scanned.options);
  if (!legacy.ok) return legacy;
  return { ok: true, server: scanned.options.server, ipc: scanned.options.ipc, command: legacy.command, args: legacy.args };
}

module.exports = { parseProxyArgs };
