/**
 * @file configFile.ts
 * @description Parse one MCP config file (JSONC, JSON5 or YAML, by source)
 * into its servers, recording where each server entry sits so a JSONC file
 * can be edited in place. No VS Code dependency; configSources.ts decides
 * which files to read.
 *
 * Every way a file can fail to be read (missing, not a regular file, too big,
 * a link out of the workspace, a syntax error, an unsupported construct)
 * ends here, as either `null` (missing, or no servers) or a
 * {@link ConfigProblem}. Nothing is thrown.
 */

import * as fs from "fs";
import { readBoundedUtf8 } from "./boundedRead";
import { parseConfigText, unreadableReason, type ConfigFormat } from "./configFormats";
import { sourceInfo, type ConfigLocation, type ConfigScope, type McpConfigSource } from "./configSources";
import { staysInside } from "./pathContainment";

/** Normalized configuration for a single MCP server parsed from a client config file. */
export interface McpServerConfig {
  /** Server name / key */
  name: string;
  /** Transport type */
  transport: "stdio" | "http" | "sse" | "unknown";
  /** The command to run (stdio) */
  command?: string;
  /** Args to the command (stdio) */
  args?: string[];
  /** Environment variables */
  env?: Record<string, string>;
  /** URL for http/sse transport (`url`, or Windsurf's `serverUrl`) */
  url?: string;
  /** Which config file this came from */
  source: McpConfigSource;
  /** Raw entry for preservation */
  raw: unknown;
  /** Where the entry sits in its file, as a list of object keys. */
  path: readonly string[];
}

/** A discovered MCP client config file and its parsed servers. */
export interface McpConfig {
  servers: McpServerConfig[];
  /** Absolute path to the config file */
  filePath: string;
  source: McpConfigSource;
  /** Whether the file belongs to the workspace or to the whole user account. */
  scope: ConfigScope;
  /** Human-readable name of the file, for messages. */
  label: string;
  /** The tool that reads the file, e.g. "Claude Code". */
  harness: string;
  format: ConfigFormat;
  /** Whether Enable Monitoring may rewrite this file. */
  rewritable: boolean;
  /** Raw parsed value for rewriting */
  raw: Record<string, unknown>;
  /** The file's text as read; edits are applied to it so comments survive. */
  text: string;
}

/** A config file that exists but could not be read. */
export interface ConfigProblem {
  readonly filePath: string;
  readonly reason: string;
}

/**
 * Bigger files are not read. Claude Code's `~/.claude.json` also holds
 * account state and history and can pass 8 MiB; a 64 MiB cap leaves room for
 * that while keeping a hostile multi-gigabyte file out of memory.
 */
const BYTES_PER_MIB = 1024 * 1024;
export const MAX_CONFIG_BYTES = 64 * BYTES_PER_MIB;

type ReadOutcome = { text: string } | { problem: string } | null;

/** The file's text, or why it was not read; null when there is no file. */
function checkStatProblem(location: ConfigLocation, stat: fs.Stats): string | null {
  if (!stat.isFile()) return "not a regular file";
  if (stat.size > MAX_CONFIG_BYTES) return `larger than ${MAX_CONFIG_BYTES / BYTES_PER_MIB} MiB`;
  if (location.confineTo && !staysInside(location.filePath, location.confineTo)) {
    return `links to a file outside the workspace (${location.confineTo}), so it was not read`;
  }
  return null;
}

function statLocation(filePath: string): { stat: fs.Stats } | { problem: string } | null {
  try {
    return { stat: fs.statSync(filePath) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    return { problem: err instanceof Error ? err.message : String(err) };
  }
}

function readText(location: ConfigLocation): ReadOutcome {
  const st = statLocation(location.filePath);
  if (st === null || "problem" in st) return st;
  const problem = checkStatProblem(location, st.stat);
  if (problem !== null) return { problem };
  try {
    return { text: readBoundedUtf8(location.filePath, MAX_CONFIG_BYTES) };
  } catch (err) {
    return { problem: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Read one config file.
 *
 * @param problems receives a {@link ConfigProblem} when the file exists but cannot be read or parsed
 * @returns null when the file is missing, unreadable, or lists no servers
 */
export function readConfigAt(location: ConfigLocation, problems: ConfigProblem[] = []): McpConfig | null {
  const filePath = location.filePath;
  const info = sourceInfo(location.source);
  const fail = (reason: string): null => {
    problems.push({ filePath, reason });
    return null;
  };

  const read = readText(location);
  if (read === null) return null;
  if ("problem" in read) return fail(read.problem);

  const parsed = parseConfigText(read.text, info.format);
  if (!parsed.ok) return fail(parsed.reason);
  const raw = parsed.value;
  if (!isRecord(raw)) return fail("the top level is not an object");

  const resolved = findServersInConfig(location, raw);
  if (resolved.error !== undefined) return fail(resolved.error);
  if (resolved.servers.length === 0) return null;
  return {
    servers: resolved.servers,
    filePath,
    source: location.source,
    scope: location.scope,
    label: location.label,
    harness: info.harness,
    format: info.format,
    rewritable: info.rewritable,
    raw,
    text: read.text,
  };
}

function findServersInConfig(location: ConfigLocation, raw: Record<string, unknown>): { servers: McpServerConfig[]; error?: string } {
  for (const mapPath of candidateMaps(location, raw)) {
    const found = valueAt(raw, mapPath);
    if (found.unreadable) return { servers: [], error: found.unreadable };
    if (!isRecord(found.value)) continue;
    if (INCLUDE in found.value) return { servers: [], error: includeReason(mapPath) };
    const servers = parseServerMap(found.value, location.source, mapPath);
    if (servers.length > 0) return { servers };
  }
  return { servers: [] };
}

/** Read every location in order, collecting the configs that list servers and the files that could not be read. */
export function readConfigs(locations: readonly ConfigLocation[]): { configs: McpConfig[]; problems: ConfigProblem[] } {
  const problems: ConfigProblem[] = [];
  const configs: McpConfig[] = [];
  for (const location of locations) {
    const config = readConfigAt(location, problems);
    if (config) configs.push(config);
  }
  // Claude Code's user and local scopes share one file, so a file that cannot be read is reported once.
  const unique = problems.filter((p, i) => problems.findIndex((q) => q.filePath === p.filePath && q.reason === p.reason) === i);
  return { configs, problems: unique };
}

/** The key paths to try: the location's own, or for Claude Code's local scope, the matching project's. */
function candidateMaps(location: ConfigLocation, raw: Record<string, unknown>): ReadonlyArray<readonly string[]> {
  if (!location.projectKey) return location.serverMaps;
  const projects = raw["projects"];
  if (!isRecord(projects)) return [];
  const { caseInsensitive } = location.projectKey;
  const want = normalizeProjectPath(location.projectKey.path, caseInsensitive);
  const key = Object.keys(projects).filter((k) => normalizeProjectPath(k, caseInsensitive) === want).pop();
  return key === undefined ? [] : location.serverMaps.map((mapPath) => ["projects", key, ...mapPath]);
}

function normalizeProjectPath(value: string, caseInsensitive: boolean): string {
  const unified = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return caseInsensitive ? unified.toLowerCase() : unified;
}

/** OpenClaw can move any object to another file with `$include`; the auditor does not follow it. */
const INCLUDE = "$include";

function includeReason(mapPath: readonly string[]): string {
  return `its server list (${mapPath.join(".")}) is split out with $include, which the auditor does not follow`;
}

/** The value at `mapPath`, or why it could not be read. `[]` is the whole document. */
function valueAt(root: Record<string, unknown>, mapPath: readonly string[]): { value?: unknown; unreadable?: string } {
  let value: unknown = root;
  for (const key of mapPath) {
    const unreadable = unreadableReason(value);
    if (unreadable) return { unreadable };
    if (!isRecord(value)) return {};
    if (!Object.prototype.hasOwnProperty.call(value, key)) return INCLUDE in value ? { unreadable: includeReason(mapPath) } : {};
    value = value[key];
  }
  const unreadable = unreadableReason(value);
  return unreadable ? { unreadable } : { value };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && unreadableReason(value) === undefined;
}

/**
 * Transport names as the tools spell them: VS Code and Claude Code use
 * `type`, Devin, OpenClaw and Hermes use `transport`. A name not listed here
 * (Claude Code's `ws`, say) is a transport the auditor does not model.
 */
const TRANSPORT_NAMES = new Map<string, McpServerConfig["transport"]>([
  ["stdio", "stdio"],
  ["http", "http"],
  ["streamable-http", "http"],
  ["streamableHttp", "http"],
  ["sse", "sse"],
]);

/** The server's URL: `url`, or `serverUrl` as Windsurf also allows. */
function urlOf(entry: Record<string, unknown>): string | undefined {
  for (const key of ["url", "serverUrl"]) if (typeof entry[key] === "string") return entry[key] as string;
  return undefined;
}

/** Work out a server's transport from `type` / `transport`, or from `command` / `url`. */
function declaredTransport(entry: Record<string, unknown>): McpServerConfig["transport"] | undefined {
  const raw = typeof entry["type"] === "string" ? entry["type"] : typeof entry["transport"] === "string" ? entry["transport"] : undefined;
  if (raw === undefined) return undefined;
  const named = TRANSPORT_NAMES.get(raw);
  if (named === undefined) return "unknown";
  return named !== "stdio" || typeof entry["command"] === "string" ? named : undefined;
}

function transportOf(entry: Record<string, unknown>): McpServerConfig["transport"] {
  const declared = declaredTransport(entry);
  if (declared !== undefined) return declared;
  if (typeof entry["command"] === "string") return "stdio";
  const url = urlOf(entry);
  return url === undefined ? "unknown" : url.includes("sse") ? "sse" : "http";
}

function parseServerEntry(name: string, entry: Record<string, unknown>, source: McpConfigSource, mapPath: readonly string[]): McpServerConfig {
  const command = typeof entry["command"] === "string" ? entry["command"] : undefined;
  const args = Array.isArray(entry["args"]) ? entry["args"].filter((a): a is string => typeof a === "string") : undefined;
  const env = isRecord(entry["env"]) ? (entry["env"] as Record<string, string>) : undefined;
  const url = urlOf(entry);
  return {
    name,
    transport: transportOf(entry),
    ...(command !== undefined ? { command } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(url !== undefined ? { url } : {}),
    source,
    raw: entry,
    path: [...mapPath, name],
  };
}

function parseServerMap(map: Record<string, unknown>, source: McpConfigSource, mapPath: readonly string[]): McpServerConfig[] {
  const servers: McpServerConfig[] = [];
  for (const [name, entry] of Object.entries(map)) {
    if (!isRecord(entry)) continue;
    if (mapPath.length === 0 && typeof entry["command"] !== "string" && typeof entry["url"] !== "string") continue;
    servers.push(parseServerEntry(name, entry, source, mapPath));
  }

  return servers;
}
