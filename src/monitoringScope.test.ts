import { describe, expect, it } from "vitest";
import type { McpConfig } from "./configFile";
import type { ConfigScope, McpConfigSource } from "./configSources";
import { alreadyConfirmed, describeRewrite, scopeSettingFrom, selectConfigs } from "./monitoringScope";

function config(filePath: string, source: McpConfigSource, scope: ConfigScope, servers: Array<{ name: string; command?: string; url?: string }>): McpConfig {
  return {
    filePath,
    source,
    scope,
    label: source,
    raw: {},
    text: "{}",
    servers: servers.map((s) => ({ name: s.name, transport: s.command ? "stdio" : "http", command: s.command, url: s.url, source, raw: {}, path: ["x", s.name] })),
  };
}

const workspace = config("/w/.vscode/mcp.json", "vscode-mcp", "workspace", [{ name: "files", command: "npx" }]);
const httpOnly = config("/w/.cursor/mcp.json", "cursor-mcp", "workspace", [{ name: "remote", url: "https://example.com" }]);
const claude = config("/h/claude.json", "claude-desktop", "global", [{ name: "notes", command: "uvx" }]);

describe("selectConfigs", () => {
  it("rewrites only workspace files by default and names the global ones it skips", () => {
    expect(selectConfigs([workspace, httpOnly, claude], "workspace")).toEqual({ selected: [workspace], skippedGlobal: [claude] });
  });

  it("includes global files when the user opts in", () => {
    expect(selectConfigs([workspace, claude], "workspaceAndGlobal")).toEqual({ selected: [workspace, claude], skippedGlobal: [] });
  });

  it("treats any unexpected setting value as workspace-only", () => {
    expect(scopeSettingFrom("workspaceAndGlobal")).toBe("workspaceAndGlobal");
    expect(scopeSettingFrom("global")).toBe("workspace");
    expect(scopeSettingFrom(undefined)).toBe("workspace");
  });
});

describe("describeRewrite", () => {
  it("lists every file that will change and every global file that will not", () => {
    const text = describeRewrite(selectConfigs([workspace, claude], "workspace"));
    expect(text).toContain("• /w/.vscode/mcp.json (vscode-mcp: files)");
    expect(text).toContain("Not changed");
    expect(text).toContain("• /h/claude.json (claude-desktop: notes)");
  });

  it("does not mention skipped files when there are none", () => {
    expect(describeRewrite(selectConfigs([workspace], "workspace"))).not.toContain("Not changed");
  });
});

describe("alreadyConfirmed", () => {
  it("is true only when every selected file was confirmed before", () => {
    const selection = selectConfigs([workspace, claude], "workspaceAndGlobal");
    expect(alreadyConfirmed(selection, ["/w/.vscode/mcp.json", "/h/claude.json"])).toBe(true);
    expect(alreadyConfirmed(selection, ["/w/.vscode/mcp.json"])).toBe(false);
    expect(alreadyConfirmed(selectConfigs([], "workspace"), [])).toBe(false);
  });
});
