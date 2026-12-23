import { describe, expect, it } from "vitest";
import type { McpConfig } from "./configFile";
import type { ConfigScope, McpConfigSource } from "./configSources";
import { alreadyConfirmed, describeRewrite, scopeSettingFrom, selectConfigs } from "./monitoringScope";

function config(filePath: string, source: McpConfigSource, scope: ConfigScope, servers: Array<{ name: string; command?: string; url?: string }>, rewritable = true): McpConfig {
  return {
    filePath,
    source,
    scope,
    label: source,
    harness: "test",
    format: "jsonc",
    rewritable,
    raw: {},
    text: "{}",
    servers: servers.map((s) => ({ name: s.name, transport: s.command ? "stdio" : "http", ...(s.command !== undefined ? { command: s.command } : {}), ...(s.url !== undefined ? { url: s.url } : {}), source, raw: {}, path: ["x", s.name] })),
  };
}

const workspace = config("/w/.vscode/mcp.json", "vscode-mcp", "workspace", [{ name: "files", command: "npx" }]);
const httpOnly = config("/w/.cursor/mcp.json", "cursor-mcp", "workspace", [{ name: "remote", url: "https://example.com" }]);
const claude = config("/h/claude.json", "claude-desktop", "global", [{ name: "notes", command: "uvx" }]);

const claudeCode = config("/w/.mcp.json", "claude-code-project", "workspace", [{ name: "db", command: "node" }], false);
const windsurf = config("/h/.codeium/windsurf/mcp_config.json", "windsurf", "global", [{ name: "git", command: "uvx" }], false);

describe("selectConfigs", () => {
  it("never selects read-only files from other harnesses, whatever the scope setting", () => {
    expect(selectConfigs([workspace, claudeCode, windsurf], "workspaceAndGlobal")).toEqual({ selected: [workspace], skippedGlobal: [] });
    expect(selectConfigs([workspace, claudeCode, windsurf], "workspace")).toEqual({ selected: [workspace], skippedGlobal: [] });
  });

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
