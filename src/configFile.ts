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
import { parseConfigText, unreadableReason, type ConfigFormat } from "./configFormats";
import { sourceInfo, type ConfigLocation, type ConfigScope, type McpConfigSource } from "./configSources";
import { staysInside } from "./pathContainment";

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
export const MAX_CONFIG_BYTES = 64 * 1024 * 1024;

type ReadOutcome = { text: string } | { problem: string } | null;

/** The file's text, or why it was not read; null when there is no file. */
function readText(location: ConfigLocation): ReadOutcome {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(location.filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    return { problem: err instanceof Error ? err.message : String(err) };
  }
  if (!stat.isFile()) return { problem: "not a regular file" };
  if (stat.size > MAX_CONFIG_BYTES) return { problem: `larger than ${MAX_CONFIG_BYTES / (1024 * 1024)} MiB` };
  if (location.confineTo && !staysInside(location.filePath, location.confineTo)) {
    return { problem: `links to a file outside the workspace (${location.confineTo}), so it was not read` };
  }
  try {
    return { text: fs.readFileSync(location.filePath, "utf-8") };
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

  for (const mapPath of candidateMaps(location, raw)) {
    const found = valueAt(raw, mapPath);
    if (found.unreadable) return fail(found.unreadable);
    if (!isRecord(found.value)) continue;
    if (INCLUDE in found.value) return fail(includeReason(mapPath));
    const servers = parseServerMap(found.value, location.source, mapPath);
    if (servers.length === 0) continue;
    return { servers, filePath, source: location.source, scope: location.scope, label: location.label, harness: info.harness, format: info.format, rewritable: info.rewritable, raw, text: read.text };
  }
  return null;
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
  const want = normalizeProjectPath(location.projectKey.path, location.projectKey.caseInsensitive);
  // The last matching key wins, as a repeated key does when the file is parsed.
  const key = Object.keys(projects).filter((k) => normalizeProjectPath(k, location.projectKey!.caseInsensitive) === want).pop();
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
function transportOf(entry: Record<string, unknown>): McpServerConfig["transport"] {
  const declared = typeof entry["type"] === "string" ? entry["type"] : typeof entry["transport"] === "string" ? entry["transport"] : undefined;
  if (declared !== undefined) {
    const named = TRANSPORT_NAMES.get(declared);
    if (named === undefined) return "unknown";
    if (named !== "stdio" || typeof entry["command"] === "string") return named;
  }
  if (typeof entry["command"] === "string") return "stdio";
  const url = urlOf(entry);
  if (url !== undefined) return url.includes("sse") ? "sse" : "http";
  return "unknown";
}

function parseServerMap(map: Record<string, unknown>, source: McpConfigSource, mapPath: readonly string[]): McpServerConfig[] {
  const servers: McpServerConfig[] = [];

  for (const [name, entry] of Object.entries(map)) {
    if (!isRecord(entry)) continue;
    // At the top level of a Cursor file, only objects that look like servers count.
    if (mapPath.length === 0 && typeof entry["command"] !== "string" && typeof entry["url"] !== "string") continue;

    const command = typeof entry["command"] === "string" ? entry["command"] : undefined;
    const args = Array.isArray(entry["args"]) ? entry["args"].filter((a): a is string => typeof a === "string") : undefined;
    const env = isRecord(entry["env"]) ? (entry["env"] as Record<string, string>) : undefined;
    const url = urlOf(entry);
    servers.push({
      name,
      transport: transportOf(entry),
      ...(command !== undefined ? { command } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(url !== undefined ? { url } : {}),
      source,
      raw: entry,
      path: [...mapPath, name],
    });
  }

  return servers;
}
