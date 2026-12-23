import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverMcpConfigs, type Host } from "./configDiscovery";
import { makeTempDir, removeDir } from "./testSupport";

let root: string;
let host: Host;
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

beforeEach(() => {
  root = makeTempDir("discovery");
  host = { platform: process.platform, home: path.join(root, "home"), env: {} };
});
afterEach(() => removeDir(root));

describe("discoverMcpConfigs", () => {
  it("reports a broken ~/.claude.json once, though two scopes read it", () => {
    write(path.join(host.home, ".claude.json"), "{ broken");
    const found = discoverMcpConfigs({ workspaceRoot: path.join(root, "ws") }, host);
    expect(found.problems).toHaveLength(1);
    expect(found.problems[0]?.filePath).toBe(path.join(host.home, ".claude.json"));
  });

  it("follows CLAUDE_CONFIG_DIR and HERMES_HOME from the host environment", () => {
    write(path.join(root, "cc", ".claude.json"), JSON.stringify({ mcpServers: { a: { command: "x" } } }));
    write(path.join(root, "hh", "config.yaml"), "mcp_servers:\n  b: {command: y}\n");
    const found = discoverMcpConfigs({}, { ...host, env: { CLAUDE_CONFIG_DIR: path.join(root, "cc"), HERMES_HOME: path.join(root, "hh") } });
    expect(found.configs.map((c) => [c.source, c.servers[0]?.name])).toEqual([["claude-code-user", "a"], ["hermes", "b"]]);
  });

  it("with includeGlobal false looks only in the workspace", () => {
    write(path.join(host.home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { g: { command: "x" } } }));
    const found = discoverMcpConfigs({ workspaceRoot: path.join(root, "ws"), includeGlobal: false }, host);
    expect(found.searched.every((l) => l.scope === "workspace")).toBe(true);
    expect(found.configs).toEqual([]);
  });

  it("with rewritableOnly reads just the files Enable Monitoring may rewrite", () => {
    write(path.join(host.home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { c: { command: "x" } } }));
    write(path.join(host.home, ".claude.json"), "{ broken");
    const found = discoverMcpConfigs({ workspaceRoot: path.join(root, "ws"), rewritableOnly: true }, host);
    expect(found.configs.map((c) => c.source)).toEqual(["cursor-global"]);
    expect(found.problems).toEqual([]);
    expect(found.searched.some((l) => l.source.startsWith("claude-code"))).toBe(false);
  });
});
