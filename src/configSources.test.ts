import { describe, expect, it } from "vitest";
import { CONFIG_SOURCES, configLocations, isKnownSource, sourceInfo } from "./configSources";
import { claudeDesktopConfigPath, defaultVsCodeUserDir } from "./harnessPaths";

const summary = (locations: ReturnType<typeof configLocations>) => locations.map((l) => [l.source, l.scope, l.filePath]);

describe("configLocations", () => {
  it("lists workspace files first, then global files, on Linux", () => {
    expect(summary(configLocations({ platform: "linux", home: "/home/u", workspaceRoot: "/w" }))).toEqual([
      ["cursor-mcp", "workspace", "/w/.cursor/mcp.json"],
      ["grok-project", "workspace", "/w/.grok/config.toml"],
      ["vscode-mcp", "workspace", "/w/.vscode/mcp.json"],
      ["vscode-settings", "workspace", "/w/.vscode/settings.json"],
      ["claude-code-project", "workspace", "/w/.mcp.json"],
      ["devin-project", "workspace", "/w/.devin/mcp_config.json"],
      ["devin-local", "workspace", "/w/.devin/mcp_config.local.json"],
      ["vscode-user-mcp", "global", "/home/u/.config/Code/User/mcp.json"],
      ["vscode-user-settings", "global", "/home/u/.config/Code/User/settings.json"],
      ["cursor-global", "global", "/home/u/.cursor/mcp.json"],
      ["claude-desktop", "global", "/home/u/.config/claude/claude_desktop_config.json"],
      ["claude-code-user", "global", "/home/u/.claude.json"],
      ["claude-code-local", "global", "/home/u/.claude.json"],
      ["claude-code-managed", "global", "/etc/claude-code/managed-mcp.json"],
      ["claude-code-managed-settings", "global", "/etc/claude-code/managed-settings.json"],
      ["windsurf", "global", "/home/u/.codeium/windsurf/mcp_config.json"],
      ["windsurf", "global", "/home/u/.codeium/windsurf-next/mcp_config.json"],
      ["windsurf", "global", "/home/u/.codeium/windsurf-insiders/mcp_config.json"],
      ["devin-user", "global", "/home/u/.config/devin/mcp_config.json"],
      ["openclaw", "global", "/home/u/.openclaw/openclaw.json"],
      ["hermes", "global", "/home/u/.hermes/config.yaml"],
      ["grok-user", "global", "/home/u/.grok/config.toml"],
    ]);
  });

  it("uses the running editor's user directory when it is known", () => {
    const locations = configLocations({ platform: "linux", home: "/home/u", userDir: "/home/u/.config/Cursor/User" });
    expect(locations.find((l) => l.source === "vscode-user-mcp")?.filePath).toBe("/home/u/.config/Cursor/User/mcp.json");
    expect(locations.some((l) => l.scope === "workspace")).toBe(false);
  });

  it("uses Windows paths and %APPDATA%", () => {
    const locations = configLocations({ platform: "win32", home: "C:\\Users\\u", appData: "C:\\Users\\u\\AppData\\Roaming", workspaceRoot: "D:\\w" });
    expect(summary(locations)).toEqual([
      ["cursor-mcp", "workspace", "D:\\w\\.cursor\\mcp.json"],
      ["grok-project", "workspace", "D:\\w\\.grok\\config.toml"],
      ["vscode-mcp", "workspace", "D:\\w\\.vscode\\mcp.json"],
      ["vscode-settings", "workspace", "D:\\w\\.vscode\\settings.json"],
      ["claude-code-project", "workspace", "D:\\w\\.mcp.json"],
      ["devin-project", "workspace", "D:\\w\\.devin\\mcp_config.json"],
      ["devin-local", "workspace", "D:\\w\\.devin\\mcp_config.local.json"],
      ["vscode-user-mcp", "global", "C:\\Users\\u\\AppData\\Roaming\\Code\\User\\mcp.json"],
      ["vscode-user-settings", "global", "C:\\Users\\u\\AppData\\Roaming\\Code\\User\\settings.json"],
      ["cursor-global", "global", "C:\\Users\\u\\.cursor\\mcp.json"],
      ["claude-desktop", "global", "C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json"],
      ["claude-code-user", "global", "C:\\Users\\u\\.claude.json"],
      ["claude-code-local", "global", "C:\\Users\\u\\.claude.json"],
      ["claude-code-managed", "global", "C:\\Program Files\\ClaudeCode\\managed-mcp.json"],
      ["claude-code-managed-settings", "global", "C:\\Program Files\\ClaudeCode\\managed-settings.json"],
      ["windsurf", "global", "C:\\Users\\u\\.codeium\\windsurf\\mcp_config.json"],
      ["windsurf", "global", "C:\\Users\\u\\.codeium\\windsurf-next\\mcp_config.json"],
      ["windsurf", "global", "C:\\Users\\u\\.codeium\\windsurf-insiders\\mcp_config.json"],
      ["devin-user", "global", "C:\\Users\\u\\AppData\\Roaming\\devin\\mcp_config.json"],
      ["openclaw", "global", "C:\\Users\\u\\.openclaw\\openclaw.json"],
      ["hermes", "global", "C:\\Users\\u\\AppData\\Local\\hermes\\config.yaml"],
      ["grok-user", "global", "C:\\Users\\u\\.grok\\config.toml"],
    ]);
  });

  it("uses macOS Application Support paths", () => {
    const opts = { platform: "darwin" as const, home: "/Users/u" };
    expect(defaultVsCodeUserDir(opts)).toBe("/Users/u/Library/Application Support/Code/User");
    expect(claudeDesktopConfigPath(opts)).toBe("/Users/u/Library/Application Support/Claude/claude_desktop_config.json");
  });

  it("lists a file reachable two ways once, as a workspace file", () => {
    const locations = configLocations({ platform: "linux", home: "/home/u", workspaceRoot: "/home/u" });
    const cursorFiles = locations.filter((l) => l.filePath === "/home/u/.cursor/mcp.json");
    expect(cursorFiles.map((l) => [l.source, l.scope])).toEqual([["cursor-mcp", "workspace"]]);
  });

  it("matches paths case-insensitively on Windows when removing duplicates", () => {
    const locations = configLocations({ platform: "win32", home: "C:\\Users\\U", workspaceRoot: "c:\\users\\u" });
    expect(locations.filter((l) => l.filePath.toLowerCase().endsWith("\\.cursor\\mcp.json"))).toHaveLength(1);
  });

  it("lists Claude Code's user and local scopes separately though they share ~/.claude.json", () => {
    const locations = configLocations({ platform: "darwin", home: "/Users/u", workspaceRoot: "/Users/u/proj" });
    const claudeJson = locations.filter((l) => l.filePath === "/Users/u/.claude.json");
    expect(claudeJson.map((l) => [l.source, l.projectKey])).toEqual([
      ["claude-code-user", undefined],
      ["claude-code-local", { path: "/Users/u/proj", caseInsensitive: true }],
    ]);
    expect(locations.find((l) => l.source === "claude-code-managed")?.filePath).toBe("/Library/Application Support/ClaudeCode/managed-mcp.json");
  });

  it("has no local-scope entry without a workspace", () => {
    expect(configLocations({ platform: "linux", home: "/home/u" }).some((l) => l.source === "claude-code-local")).toBe(false);
  });

  it("confines workspace files to the workspace and leaves global files unconfined", () => {
    const locations = configLocations({ platform: "linux", home: "/home/u", workspaceRoot: "/w" });
    expect(locations.filter((l) => l.scope === "workspace").every((l) => l.confineTo === "/w")).toBe(true);
    expect(locations.filter((l) => l.scope === "global").every((l) => l.confineTo === undefined)).toBe(true);
  });

  it("marks only the original editor and Claude Desktop files as rewritable", () => {
    const rewritable = CONFIG_SOURCES.filter((s) => sourceInfo(s).rewritable);
    expect(rewritable).toEqual(["cursor-mcp", "vscode-mcp", "vscode-settings", "vscode-user-mcp", "vscode-user-settings", "cursor-global", "claude-desktop"]);
    expect(sourceInfo("unknown").rewritable).toBe(false);
  });

  it("reads OpenClaw as JSON5 and Hermes as YAML", () => {
    expect([sourceInfo("openclaw").format, sourceInfo("hermes").format, sourceInfo("windsurf").format]).toEqual(["json5", "yaml", "jsonc"]);
    expect(sourceInfo("openclaw").serverMaps).toEqual([["mcp", "servers"]]);
    expect(sourceInfo("hermes").serverMaps).toEqual([["mcp_servers"]]);
  });

  it("knows its own source names", () => {
    expect(isKnownSource("vscode-mcp")).toBe(true);
    expect(isKnownSource("unknown")).toBe(true);
    expect(isKnownSource("vscode-insiders")).toBe(false);
    expect(isKnownSource("hermes")).toBe(true);
    expect(isKnownSource("toString")).toBe(false);
  });
});
