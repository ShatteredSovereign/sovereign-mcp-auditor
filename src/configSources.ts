/**
 * @file configSources.ts
 * @description Every MCP config file the auditor knows about: which tool owns
 * it, where it lives, its format, which key holds its servers, whether it
 * belongs to the open workspace or to the whole user account, and whether
 * Enable Monitoring may rewrite it. Per-OS paths come from harnessPaths.ts.
 *
 * | Source                         | File                                         | Servers under                   | Scope     | Rewritten |
 * | ------------------------------ | -------------------------------------------- | ------------------------------- | --------- | --------- |
 * | `cursor-mcp`                   | `<workspace>/.cursor/mcp.json`               | `mcpServers` (or the top level) | workspace | yes       |
 * | `vscode-mcp`                   | `<workspace>/.vscode/mcp.json`               | `servers`                       | workspace | yes       |
 * | `vscode-settings`              | `<workspace>/.vscode/settings.json`          | `mcp.servers` / `mcpServers`    | workspace | yes       |
 * | `claude-code-project`          | `<workspace>/.mcp.json`                      | `mcpServers`                    | workspace | no        |
 * | `devin-project`                | `<workspace>/.devin/mcp_config.json`         | `mcpServers`                    | workspace | no        |
 * | `devin-local`                  | `<workspace>/.devin/mcp_config.local.json`   | `mcpServers`                    | workspace | no        |
 * | `vscode-user-mcp`              | `<editor user dir>/mcp.json`                 | `servers`                       | global    | yes       |
 * | `vscode-user-settings`         | `<editor user dir>/settings.json`            | `mcp.servers` / `mcpServers`    | global    | yes       |
 * | `cursor-global`                | `~/.cursor/mcp.json`                         | `mcpServers`                    | global    | yes       |
 * | `claude-desktop`               | Claude Desktop's `claude_desktop_config.json`| `mcpServers`                    | global    | yes       |
 * | `claude-code-user`             | `~/.claude.json`                             | `mcpServers`                    | global    | no        |
 * | `claude-code-local`            | `~/.claude.json`                             | `projects.<workspace>.mcpServers`| global   | no        |
 * | `claude-code-managed`          | `<system dir>/managed-mcp.json`              | `mcpServers`                    | global    | no        |
 * | `claude-code-managed-settings` | `<system dir>/managed-settings.json`         | `managedMcpServers`             | global    | no        |
 * | `windsurf`                     | `~/.codeium/<channel>/mcp_config.json`       | `mcpServers`                    | global    | no        |
 * | `devin-user`                   | `~/.config/devin/mcp_config.json`            | `mcpServers`                    | global    | no        |
 * | `openclaw`                     | `~/.openclaw/openclaw.json` (JSON5)          | `mcp.servers`                   | global    | no        |
 * | `hermes`                       | `~/.hermes/config.yaml` (YAML)               | `mcp_servers`                   | global    | no        |
 * | `grok-project`                 | `<workspace>/.grok/config.toml` (TOML)       | `mcp_servers`                   | workspace | no        |
 * | `grok-user`                    | `~/.grok/config.toml` (TOML)                 | `mcp_servers`                   | global    | no        |
 *
 * Files added for other harnesses are read only. Enable Monitoring never
 * rewrites them: their tools rewrite some of them themselves (Claude Code
 * keeps account state in `~/.claude.json`), and two are not JSONC.
 *
 * No VS Code dependency, so every path is unit tested for each platform.
 */

import * as path from "path";
import {
  claudeCodeManagedDir,
  claudeCodeUserConfigPath,
  claudeDesktopConfigPath,
  defaultVsCodeUserDir,
  devinUserConfigPath,
  grokUserConfigPath,
  hermesConfigPath,
  openClawConfigPath,
  windsurfConfigPaths,
  type MachineInputs,
} from "./harnessPaths";
import type { ConfigFormat } from "./configFormats";

export const CONFIG_SOURCES = [
  "cursor-mcp",
  "vscode-mcp",
  "vscode-settings",
  "vscode-user-mcp",
  "vscode-user-settings",
  "cursor-global",
  "claude-desktop",
  "claude-code-project",
  "claude-code-user",
  "claude-code-local",
  "claude-code-managed",
  "claude-code-managed-settings",
  "windsurf",
  "devin-project",
  "devin-local",
  "devin-user",
  "openclaw",
  "hermes",
  "grok-project",
  "grok-user",
] as const;

/** Where an MCP config came from. */
export type McpConfigSource = (typeof CONFIG_SOURCES)[number] | "unknown";

/** Workspace files belong to the open folder; global files affect every window and other apps. */
export type ConfigScope = "workspace" | "global";

/** Everything that is true of every file of one source. */
export interface SourceInfo {
  /** The tool that reads the file, for people: "Claude Code", "Windsurf". */
  readonly harness: string;
  readonly format: ConfigFormat;
  /** Whether Enable Monitoring may rewrite the file. */
  readonly rewritable: boolean;
  /** Key paths that may hold the server map, tried in order. `[]` means the top level. */
  readonly serverMaps: ReadonlyArray<readonly string[]>;
}

/** One config file the auditor may read. */
export interface ConfigLocation {
  readonly source: McpConfigSource;
  readonly scope: ConfigScope;
  readonly filePath: string;
  /** Human-readable name for messages, e.g. "VS Code workspace mcp.json". */
  readonly label: string;
  /** Key paths that may hold the server map, tried in order. `[]` means the top level. */
  readonly serverMaps: ReadonlyArray<readonly string[]>;
  /**
   * The workspace folder a workspace file must stay inside. A file that is a
   * link to somewhere outside it is not read: a cloned repository should not
   * make the auditor read files elsewhere on the machine.
   */
  readonly confineTo?: string;
  /**
   * For Claude Code's local scope: the server map sits under
   * `projects[<key>].mcpServers`, where the key is this folder's path as
   * Claude Code wrote it. Keys are compared with slashes unified and, on
   * Windows and macOS, case ignored.
   */
  readonly projectKey?: { readonly path: string; readonly caseInsensitive: boolean };
}

/** What {@link configLocations} needs to know about the machine. */
export interface LocationInputs extends MachineInputs {
  /** First workspace folder, if a folder is open. */
  readonly workspaceRoot?: string;
  /**
   * The running editor's `User` directory (VS Code, VS Code Insiders, Cursor,
   * a portable install or a custom `--user-data-dir`). Defaults to VS Code's.
   */
  readonly userDir?: string;
}

const SETTINGS_SERVER_MAPS: ReadonlyArray<readonly string[]> = [["mcp", "servers"], ["mcp.servers"], ["mcpServers"]];
const MCP_SERVERS: ReadonlyArray<readonly string[]> = [["mcpServers"]];

const jsonc = (harness: string, serverMaps: ReadonlyArray<readonly string[]>, rewritable: boolean): SourceInfo => ({ harness, format: "jsonc", rewritable, serverMaps });

const SOURCE_INFO: Record<McpConfigSource, SourceInfo> = {
  "cursor-mcp": jsonc("Grok Build", [["mcpServers"], []], true),
  "vscode-mcp": jsonc("VS Code", [["servers"]], true),
  "vscode-settings": jsonc("VS Code", SETTINGS_SERVER_MAPS, true),
  "vscode-user-mcp": jsonc("VS Code / Grok Build", [["servers"]], true),
  "vscode-user-settings": jsonc("VS Code / Grok Build", SETTINGS_SERVER_MAPS, true),
  "cursor-global": jsonc("Grok Build", MCP_SERVERS, true),
  "claude-desktop": jsonc("Claude Desktop", MCP_SERVERS, true),
  "claude-code-project": jsonc("Claude Code", MCP_SERVERS, false),
  "claude-code-user": jsonc("Claude Code", MCP_SERVERS, false),
  "claude-code-local": jsonc("Claude Code", MCP_SERVERS, false),
  "claude-code-managed": jsonc("Claude Code", MCP_SERVERS, false),
  "claude-code-managed-settings": jsonc("Claude Code", [["managedMcpServers"]], false),
  windsurf: jsonc("Windsurf", MCP_SERVERS, false),
  "devin-project": jsonc("Devin", MCP_SERVERS, false),
  "devin-local": jsonc("Devin", MCP_SERVERS, false),
  "devin-user": jsonc("Devin", MCP_SERVERS, false),
  openclaw: { harness: "OpenClaw", format: "json5", rewritable: false, serverMaps: [["mcp", "servers"]] },
  hermes: { harness: "Hermes Agent", format: "yaml", rewritable: false, serverMaps: [["mcp_servers"]] },
  "grok-project": { harness: "Grok Build", format: "toml", rewritable: false, serverMaps: [["mcp_servers"]] },
  "grok-user": { harness: "Grok Build", format: "toml", rewritable: false, serverMaps: [["mcp_servers"]] },
  unknown: jsonc("unknown", [["mcpServers"], ["servers"], ...SETTINGS_SERVER_MAPS, []], false),
};

/** What is true of every file of this source. */
export function sourceInfo(source: McpConfigSource): SourceInfo {
  return SOURCE_INFO[source];
}

/** Key paths that may hold the server map in a file of this kind. */
export function serverMapsFor(source: McpConfigSource): ReadonlyArray<readonly string[]> {
  return SOURCE_INFO[source].serverMaps;
}

/** True for a source name this version knows. */
export function isKnownSource(value: unknown): value is McpConfigSource {
  return value === "unknown" || (CONFIG_SOURCES as readonly unknown[]).includes(value);
}

type Entry = Omit<ConfigLocation, "serverMaps">;

function workspaceEntries(root: string, p: path.PlatformPath): Entry[] {
  const at = (source: McpConfigSource, label: string, ...parts: string[]): Entry => ({ source, scope: "workspace", filePath: p.join(root, ...parts), label, confineTo: root });
  return [
    at("cursor-mcp", "Grok Build workspace .cursor/mcp.json", ".cursor", "mcp.json"),
    at("grok-project", "Grok Build project .grok/config.toml", ".grok", "config.toml"),
    at("vscode-mcp", "VS Code workspace mcp.json", ".vscode", "mcp.json"),
    at("vscode-settings", "VS Code workspace settings.json", ".vscode", "settings.json"),
    at("claude-code-project", "Claude Code project .mcp.json", ".mcp.json"),
    at("devin-project", "Devin project .devin/mcp_config.json", ".devin", "mcp_config.json"),
    at("devin-local", "Devin local .devin/mcp_config.local.json", ".devin", "mcp_config.local.json"),
  ];
}

function globalEntries(inputs: LocationInputs, p: path.PlatformPath): Entry[] {
  const userDir = inputs.userDir ?? defaultVsCodeUserDir(inputs);
  const managedDir = claudeCodeManagedDir(inputs.platform);
  const claudeJson = claudeCodeUserConfigPath(inputs);
  const at = (source: McpConfigSource, label: string, filePath: string): Entry => ({ source, scope: "global", filePath, label });
  const entries: Entry[] = [
    at("vscode-user-mcp", "editor user mcp.json", p.join(userDir, "mcp.json")),
    at("vscode-user-settings", "editor user settings.json", p.join(userDir, "settings.json")),
    at("cursor-global", "Grok Build global ~/.cursor/mcp.json", p.join(inputs.home, ".cursor", "mcp.json")),
    at("claude-desktop", "Claude Desktop config", claudeDesktopConfigPath(inputs)),
    at("claude-code-user", "Claude Code user scope (~/.claude.json)", claudeJson),
  ];
  if (inputs.workspaceRoot) {
    const caseInsensitive = inputs.platform === "win32" || inputs.platform === "darwin";
    entries.push({ ...at("claude-code-local", "Claude Code local scope (~/.claude.json, this project)", claudeJson), projectKey: { path: inputs.workspaceRoot, caseInsensitive } });
  }
  entries.push(
    at("claude-code-managed", "Claude Code managed-mcp.json", p.join(managedDir, "managed-mcp.json")),
    at("claude-code-managed-settings", "Claude Code managed-settings.json", p.join(managedDir, "managed-settings.json")),
    ...windsurfConfigPaths(inputs).map(({ channel, filePath }) => at("windsurf", `Windsurf ${channel} mcp_config.json`, filePath)),
    at("devin-user", "Devin user mcp_config.json", devinUserConfigPath(inputs)),
    at("openclaw", "OpenClaw openclaw.json", openClawConfigPath(inputs)),
    at("hermes", "Hermes Agent config.yaml", hermesConfigPath(inputs)),
    at("grok-user", "Grok Build user config.toml", grokUserConfigPath(inputs))
  );
  return entries;
}

/**
 * Every config file to look at, workspace files first. A file reachable two
 * ways (for example when the workspace is the home folder, so
 * `.cursor/mcp.json` is also Cursor's global file) is listed once, as a
 * workspace file. Claude Code's user and local scopes share one file and are
 * listed separately, because they hold different server maps.
 */
export function configLocations(inputs: LocationInputs): ConfigLocation[] {
  const p = inputs.platform === "win32" ? path.win32 : path.posix;
  const entries = [...(inputs.workspaceRoot ? workspaceEntries(inputs.workspaceRoot, p) : []), ...globalEntries(inputs, p)];

  const seen = new Set<string>();
  const fold = inputs.platform === "win32" || inputs.platform === "darwin";
  const key = (entry: Entry): string => {
    const file = p.resolve(entry.filePath);
    return `${fold ? file.toLowerCase() : file}${entry.projectKey ? "#project" : ""}`;
  };
  const locations: ConfigLocation[] = [];
  for (const entry of entries) {
    const k = key(entry);
    if (seen.has(k)) continue;
    seen.add(k);
    locations.push({ ...entry, serverMaps: SOURCE_INFO[entry.source].serverMaps });
  }
  return locations;
}
