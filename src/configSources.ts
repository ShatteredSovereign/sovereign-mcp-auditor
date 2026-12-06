/**
 * @file configSources.ts
 * @description Every MCP config file the auditor knows about: where it lives
 * on each platform, which key holds its servers, and whether it belongs to the
 * open workspace or to the whole user account.
 *
 * | Source                 | File                                         | Servers under                    | Scope     |
 * | ---------------------- | -------------------------------------------- | -------------------------------- | --------- |
 * | `cursor-mcp`           | `<workspace>/.cursor/mcp.json`               | `mcpServers` (or the top level)  | workspace |
 * | `vscode-mcp`           | `<workspace>/.vscode/mcp.json`               | `servers`                        | workspace |
 * | `vscode-settings`      | `<workspace>/.vscode/settings.json`          | `mcp.servers` / `mcpServers`     | workspace |
 * | `vscode-user-mcp`      | `<editor user dir>/mcp.json`                 | `servers`                        | global    |
 * | `vscode-user-settings` | `<editor user dir>/settings.json`            | `mcp.servers` / `mcpServers`     | global    |
 * | `cursor-global`        | `~/.cursor/mcp.json`                         | `mcpServers`                     | global    |
 * | `claude-desktop`       | Claude Desktop's `claude_desktop_config.json`| `mcpServers`                     | global    |
 *
 * No VS Code dependency, so every path is unit tested for each platform.
 */

import * as path from "path";

export const CONFIG_SOURCES = [
  "cursor-mcp",
  "vscode-mcp",
  "vscode-settings",
  "vscode-user-mcp",
  "vscode-user-settings",
  "cursor-global",
  "claude-desktop",
] as const;

/** Where an MCP config came from. */
export type McpConfigSource = (typeof CONFIG_SOURCES)[number] | "unknown";

/** Workspace files belong to the open folder; global files affect every window and other apps. */
export type ConfigScope = "workspace" | "global";

/** One config file the auditor may read. */
export interface ConfigLocation {
  readonly source: McpConfigSource;
  readonly scope: ConfigScope;
  readonly filePath: string;
  /** Human-readable name for messages, e.g. "VS Code workspace mcp.json". */
  readonly label: string;
  /** Key paths that may hold the server map, tried in order. `[]` means the top level. */
  readonly serverMaps: ReadonlyArray<readonly string[]>;
}

/** What {@link configLocations} needs to know about the machine. */
export interface LocationInputs {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** `%APPDATA%` on Windows. */
  readonly appData?: string;
  /** First workspace folder, if a folder is open. */
  readonly workspaceRoot?: string;
  /**
   * The running editor's `User` directory (VS Code, VS Code Insiders, Cursor,
   * a portable install or a custom `--user-data-dir`). Defaults to VS Code's.
   */
  readonly userDir?: string;
}

const SETTINGS_SERVER_MAPS: ReadonlyArray<readonly string[]> = [["mcp", "servers"], ["mcp.servers"], ["mcpServers"]];

/** Where each kind of file keeps its servers, tried in order. `[]` means the top level. */
const SERVER_MAPS: Record<McpConfigSource, ReadonlyArray<readonly string[]>> = {
  "cursor-mcp": [["mcpServers"], []],
  "vscode-mcp": [["servers"]],
  "vscode-settings": SETTINGS_SERVER_MAPS,
  "vscode-user-mcp": [["servers"]],
  "vscode-user-settings": SETTINGS_SERVER_MAPS,
  "cursor-global": [["mcpServers"]],
  "claude-desktop": [["mcpServers"]],
  unknown: [["mcpServers"], ["servers"], ...SETTINGS_SERVER_MAPS, []],
};

/** Key paths that may hold the server map in a file of this kind. */
export function serverMapsFor(source: McpConfigSource): ReadonlyArray<readonly string[]> {
  return SERVER_MAPS[source];
}

/** True for a source name this version knows. */
export function isKnownSource(value: unknown): value is McpConfigSource {
  return value === "unknown" || (CONFIG_SOURCES as readonly unknown[]).includes(value);
}

/** VS Code's default `User` directory on each platform. */
export function defaultVsCodeUserDir(inputs: Pick<LocationInputs, "platform" | "home" | "appData">): string {
  if (inputs.platform === "win32") return path.win32.join(inputs.appData ?? path.win32.join(inputs.home, "AppData", "Roaming"), "Code", "User");
  if (inputs.platform === "darwin") return path.posix.join(inputs.home, "Library", "Application Support", "Code", "User");
  return path.posix.join(inputs.home, ".config", "Code", "User");
}

/** Claude Desktop's config file on each platform. */
export function claudeDesktopConfigPath(inputs: Pick<LocationInputs, "platform" | "home" | "appData">): string {
  if (inputs.platform === "win32") {
    return path.win32.join(inputs.appData ?? path.win32.join(inputs.home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  }
  if (inputs.platform === "darwin") return path.posix.join(inputs.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  // Claude Desktop has no official Linux build; this is where earlier versions of the auditor looked.
  return path.posix.join(inputs.home, ".config", "claude", "claude_desktop_config.json");
}

/**
 * Every config file to look at, workspace files first. A file reachable two
 * ways (for example when the workspace is the home folder, so
 * `.cursor/mcp.json` is also Cursor's global file) is listed once, as a
 * workspace file.
 */
export function configLocations(inputs: LocationInputs): ConfigLocation[] {
  const p = inputs.platform === "win32" ? path.win32 : path.posix;
  const userDir = inputs.userDir ?? defaultVsCodeUserDir(inputs);
  const locations: ConfigLocation[] = [];

  if (inputs.workspaceRoot) {
    const root = inputs.workspaceRoot;
    locations.push(
      { source: "cursor-mcp", scope: "workspace", filePath: p.join(root, ".cursor", "mcp.json"), label: "Cursor workspace mcp.json", serverMaps: SERVER_MAPS["cursor-mcp"] },
      { source: "vscode-mcp", scope: "workspace", filePath: p.join(root, ".vscode", "mcp.json"), label: "VS Code workspace mcp.json", serverMaps: SERVER_MAPS["vscode-mcp"] },
      { source: "vscode-settings", scope: "workspace", filePath: p.join(root, ".vscode", "settings.json"), label: "VS Code workspace settings.json", serverMaps: SETTINGS_SERVER_MAPS }
    );
  }
  locations.push(
    { source: "vscode-user-mcp", scope: "global", filePath: p.join(userDir, "mcp.json"), label: "editor user mcp.json", serverMaps: SERVER_MAPS["vscode-user-mcp"] },
    { source: "vscode-user-settings", scope: "global", filePath: p.join(userDir, "settings.json"), label: "editor user settings.json", serverMaps: SETTINGS_SERVER_MAPS },
    { source: "cursor-global", scope: "global", filePath: p.join(inputs.home, ".cursor", "mcp.json"), label: "Cursor global ~/.cursor/mcp.json", serverMaps: SERVER_MAPS["cursor-global"] },
    { source: "claude-desktop", scope: "global", filePath: claudeDesktopConfigPath(inputs), label: "Claude Desktop config", serverMaps: SERVER_MAPS["claude-desktop"] }
  );

  const seen = new Set<string>();
  const key = (file: string): string => (inputs.platform === "win32" || inputs.platform === "darwin" ? p.resolve(file).toLowerCase() : p.resolve(file));
  return locations.filter((location) => {
    const k = key(location.filePath);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
