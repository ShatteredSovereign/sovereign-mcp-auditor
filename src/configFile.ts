/**
 * @file configFile.ts
 * @description Parse one MCP config file (JSONC) into its servers, recording
 * where each server entry sits so it can be edited in place. No VS Code
 * dependency; configReader.ts decides which files to read.
 */

import * as fs from "fs";
import { findNode, JsoncError, nodeValue, parseJsoncTree } from "./jsonc";
import type { ConfigLocation, ConfigScope, McpConfigSource } from "./configSources";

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
  /** URL for http/sse transport */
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
  /** Raw parsed JSON for rewriting */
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
 * Read one config file.
 *
 * @param problems receives a {@link ConfigProblem} when the file exists but cannot be read or parsed
 * @returns null when the file is missing, unreadable, or lists no servers
 */
export function readConfigAt(location: ConfigLocation, problems: ConfigProblem[] = []): McpConfig | null {
  const filePath = location.filePath;
  if (!fs.existsSync(filePath)) return null;
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch (err) {
    problems.push({ filePath, reason: err instanceof Error ? err.message : String(err) });
    return null;
  }

  let root;
  try {
    root = parseJsoncTree(text);
  } catch (err) {
    problems.push({ filePath, reason: err instanceof JsoncError ? `not valid JSON: ${err.message}` : String(err) });
    return null;
  }
  const raw = nodeValue(root);
  if (!isRecord(raw)) {
    problems.push({ filePath, reason: "the top level is not a JSON object" });
    return null;
  }

  for (const mapPath of location.serverMaps) {
    const node = mapPath.length === 0 ? root : findNode(root, mapPath);
    const map = node ? nodeValue(node) : undefined;
    if (!isRecord(map)) continue;
    const servers = parseServerMap(map, location.source, mapPath);
    if (servers.length === 0) continue;
    return { servers, filePath, source: location.source, scope: location.scope, label: location.label, raw, text };
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Work out a server's transport from VS Code's `type` field, or from `command` / `url`. */
function transportOf(entry: Record<string, unknown>): McpServerConfig["transport"] {
  const type = entry["type"];
  if (type === "http" || type === "sse") return type;
  if (typeof entry["command"] === "string") return "stdio";
  if (typeof entry["url"] === "string") return entry["url"].includes("sse") ? "sse" : "http";
  return "unknown";
}

function parseServerMap(
  map: Record<string, unknown>,
  source: McpConfigSource,
  mapPath: readonly string[]
): McpServerConfig[] {
  const servers: McpServerConfig[] = [];

  for (const [name, entry] of Object.entries(map)) {
    if (!isRecord(entry)) continue;
    // At the top level of a Cursor file, only objects that look like servers count.
    if (mapPath.length === 0 && typeof entry["command"] !== "string" && typeof entry["url"] !== "string") continue;

    servers.push({
      name,
      transport: transportOf(entry),
      command: typeof entry["command"] === "string" ? entry["command"] : undefined,
      args: Array.isArray(entry["args"]) ? entry["args"].filter((a): a is string => typeof a === "string") : undefined,
      env: isRecord(entry["env"]) ? (entry["env"] as Record<string, string>) : undefined,
      url: typeof entry["url"] === "string" ? entry["url"] : undefined,
      source,
      raw: entry,
      path: [...mapPath, name],
    });
  }

  return servers;
}
