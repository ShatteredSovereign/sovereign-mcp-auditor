/**
 * Peel nested auditor proxy layers back to the server command they wrap.
 */

/** A server launch command: the executable and its arguments. */
export interface UnwrappedCommand {
  command: string;
  args: string[];
}

/** True when `command` + `args` launch the auditor proxy (`node .../mcpProxy.js ...`). */
export function commandIsProxyLayer(command: string | undefined, args: readonly string[] | undefined): boolean {
  return command === "node" && !!args && args.length > 0 && (args[0]?.endsWith("mcpProxy.js") ?? false);
}

/** True when the newest backup is already a copy of the file that would be saved. */
export function backupAlreadyStored(current: string, newest: string | undefined): boolean {
  return newest !== undefined && newest === current;
}

/**
 * True when at least one stdio server in the file is still unproxied, which
 * means the file holds an original that must be backed up before rewriting.
 */
export function fileNeedsBackup(
  servers: ReadonlyArray<{ transport: string; command?: string; args?: string[] }>
): boolean {
  return servers.some((server) =>
    server.transport === "stdio" && !!server.command && !commandIsProxyLayer(server.command, server.args)
  );
}

/** What a proxy layer's arguments say it launches. */
export type ProxyArgs =
  | { ok: true; server: string | undefined; ipc: string | undefined; command: string; args: string[] }
  | { ok: false; error: string };

/**
 * Read a proxy command line (the arguments after `mcpProxy.js`). A TypeScript
 * copy of `parseProxyArgs` in proxyArgs.js, which the proxy itself uses;
 * proxyArgs.test.ts checks the two agree.
 */
function scanProxyFlags(argv: readonly string[]): { ok: true; options: Record<string, string>; rest: string[] | null } | { ok: false; error: string } {
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (flag === "--") return { ok: true, options, rest: argv.slice(i + 1) };
    if (flag === undefined || !flag.startsWith("--") || i + 1 >= argv.length) {
      return { ok: false, error: `unexpected argument ${JSON.stringify(flag)}` };
    }
    const val = argv[i + 1];
    if (val !== undefined) options[flag.slice(2)] = val;
  }
  return { ok: true, options, rest: null };
}

function parseLegacyArgs(options: Record<string, string>): ProxyArgs {
  if (typeof options.target !== "string") return { ok: false, error: "no server command (expected -- <command> [args...])" };
  let args: unknown;
  try {
    args = JSON.parse(options.args === undefined ? "[]" : options.args);
  } catch {
    return { ok: false, error: "--args is not valid JSON" };
  }
  if (!Array.isArray(args) || args.some((item) => typeof item !== "string")) {
    return { ok: false, error: "--args is not a JSON array of strings" };
  }
  return { ok: true, server: options.server, ipc: options.ipc, command: options.target, args: args as string[] };
}

/** Parse a proxy command line (the arguments after `mcpProxy.js`). */
export function parseProxyArgs(argv: readonly string[]): ProxyArgs {
  const scanned = scanProxyFlags(argv);
  if (!scanned.ok) return scanned;
  if (scanned.rest !== null) {
    const cmd = scanned.rest[0];
    if (cmd === undefined) return { ok: false, error: "no server command after --" };
    return { ok: true, server: scanned.options.server, ipc: scanned.options.ipc, command: cmd, args: scanned.rest.slice(1) };
  }
  return parseLegacyArgs(scanned.options);
}

/**
 * Peel nested proxy layers (from repeated enables) back to the real server
 * command. A layer that cannot be read is left as it is.
 */
export function unwrapProxiedServer(command: string, args: readonly string[]): UnwrappedCommand {
  let currentCommand = command;
  let currentArgs = [...args];
  while (commandIsProxyLayer(currentCommand, currentArgs)) {
    const parsed = parseProxyArgs(currentArgs.slice(1));
    if (!parsed.ok) break;
    currentCommand = parsed.command;
    currentArgs = parsed.args;
  }
  return { command: currentCommand, args: currentArgs };
}

/** Marker key the auditor writes on every proxied server entry. */
export const ORIGINAL_MARKER = "_sovereign_original";

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
}

/**
 * The original form of one proxied server entry: the command and arguments it
 * wrapped (from the marker the auditor writes, or by peeling proxy layers when
 * the marker is missing), with the marker removed and other fields kept.
 *
 * @returns null when the entry is not a proxy entry
 */
/** Raw MCP server config entry read from a config file. */
export interface RawServerEntry {
  readonly command?: unknown;
  readonly args?: unknown;
  readonly [key: string]: unknown;
}

/** Unwrap a single raw MCP server config entry if it is wrapped by this proxy. */
export function unwrapEntry(entry: RawServerEntry): RawServerEntry | null {
  const command = typeof entry.command === "string" ? entry.command : undefined;
  const args = asStringArray(entry.args);
  if (!commandIsProxyLayer(command, args)) return null;

  const marker = entry[ORIGINAL_MARKER];
  const original = typeof marker === "object" && marker !== null ? (marker as Record<string, unknown>) : undefined;
  const peeled = unwrapProxiedServer(command as string, args as string[]);
  const restored: Record<string, unknown> = { ...entry };
  delete restored[ORIGINAL_MARKER];
  restored.command = typeof original?.command === "string" ? original.command : peeled.command;
  restored.args = asStringArray(original?.args) ?? peeled.args;
  return restored;
}

/** A server entry and where it sits in its config file. */
export interface LocatedEntry {
  readonly name: string;
  readonly path: readonly string[];
  readonly raw: unknown;
}

/** Edits that put each proxied entry back, and the names of those servers. */
export interface UnwrapPlan {
  readonly edits: ReadonlyArray<{ readonly path: readonly string[]; readonly value: unknown }>;
  readonly unwrapped: readonly string[];
}

/** Where the outermost proxy layer of `entry` reports, if it is a readable proxy entry. */
export function proxyIpcPath(entry: RawServerEntry): string | undefined {
  const command = typeof entry.command === "string" ? entry.command : undefined;
  const args = asStringArray(entry.args);
  if (!commandIsProxyLayer(command, args)) return undefined;
  const parsed = parseProxyArgs((args as string[]).slice(1));
  return parsed.ok ? parsed.ipc : undefined;
}

/**
 * Plan the edits that put every auditor proxy entry back to the server it
 * wraps, without needing a backup file. Entries that are not proxied are left
 * alone, and so is any entry `shouldUnwrap` rejects (given the IPC path the
 * entry reports to: entries of another running window are kept). This is how
 * a config is recovered when its backup cannot be used.
 */
export function planUnwrap(
  entries: readonly LocatedEntry[],
  shouldUnwrap: (ipcPath: string | undefined) => boolean = () => true
): UnwrapPlan {
  const edits: Array<{ path: readonly string[]; value: unknown }> = [];
  const unwrapped: string[] = [];
  for (const entry of entries) {
    if (typeof entry.raw !== "object" || entry.raw === null || Array.isArray(entry.raw)) continue;
    if (!shouldUnwrap(proxyIpcPath(entry.raw as Record<string, unknown>))) continue;
    const restored = unwrapEntry(entry.raw as Record<string, unknown>);
    if (!restored) continue;
    edits.push({ path: entry.path, value: restored });
    unwrapped.push(entry.name);
  }
  return { edits, unwrapped };
}
