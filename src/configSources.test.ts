import { describe, expect, it } from "vitest";
import { claudeDesktopConfigPath, configLocations, defaultVsCodeUserDir, isKnownSource } from "./configSources";

const summary = (locations: ReturnType<typeof configLocations>) => locations.map((l) => [l.source, l.scope, l.filePath]);

describe("configLocations", () => {
  it("lists workspace files first, then global files, on Linux", () => {
    expect(summary(configLocations({ platform: "linux", home: "/home/u", workspaceRoot: "/w" }))).toEqual([
      ["cursor-mcp", "workspace", "/w/.cursor/mcp.json"],
      ["vscode-mcp", "workspace", "/w/.vscode/mcp.json"],
      ["vscode-settings", "workspace", "/w/.vscode/settings.json"],
      ["vscode-user-mcp", "global", "/home/u/.config/Code/User/mcp.json"],
      ["vscode-user-settings", "global", "/home/u/.config/Code/User/settings.json"],
      ["cursor-global", "global", "/home/u/.cursor/mcp.json"],
      ["claude-desktop", "global", "/home/u/.config/claude/claude_desktop_config.json"],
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
      ["vscode-mcp", "workspace", "D:\\w\\.vscode\\mcp.json"],
      ["vscode-settings", "workspace", "D:\\w\\.vscode\\settings.json"],
      ["vscode-user-mcp", "global", "C:\\Users\\u\\AppData\\Roaming\\Code\\User\\mcp.json"],
      ["vscode-user-settings", "global", "C:\\Users\\u\\AppData\\Roaming\\Code\\User\\settings.json"],
      ["cursor-global", "global", "C:\\Users\\u\\.cursor\\mcp.json"],
      ["claude-desktop", "global", "C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json"],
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

  it("knows its own source names", () => {
    expect(isKnownSource("vscode-mcp")).toBe(true);
    expect(isKnownSource("unknown")).toBe(true);
    expect(isKnownSource("vscode-insiders")).toBe(false);
  });
});
