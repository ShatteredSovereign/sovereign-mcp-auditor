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

describe("Grok Build discovery", () => {
  it("finds project and user .grok/config.toml files and still reads .cursor/mcp.json as Grok Build", () => {
    const ws = path.join(root, "ws");
    write(path.join(ws, ".grok", "config.toml"), '[mcp_servers.project]\ncommand = "node"\nargs = ["p.js"]\n');
    write(path.join(ws, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { compat: { command: "node" } } }));
    write(path.join(host.home, ".grok", "config.toml"), '[mcp_servers.user]\nurl = "https://u.example/mcp"\n');
    const found = discoverMcpConfigs({ workspaceRoot: ws }, host);
    expect(found.configs.map((c) => [c.source, c.harness, c.servers.map((s) => s.name)])).toEqual([
      ["cursor-mcp", "Grok Build", ["compat"]],
      ["grok-project", "Grok Build", ["project"]],
      ["grok-user", "Grok Build", ["user"]],
    ]);
  });

  it("follows GROK_HOME for the user config and skips both TOML files for the extension (rewritableOnly)", () => {
    write(path.join(root, "gh", "config.toml"), '[mcp_servers.moved]\ncommand = "x"\n');
    const moved = discoverMcpConfigs({}, { ...host, env: { GROK_HOME: path.join(root, "gh") } });
    expect(moved.configs.map((c) => [c.source, c.servers[0]?.name])).toEqual([["grok-user", "moved"]]);
    const ws = path.join(root, "ws");
    write(path.join(ws, ".grok", "config.toml"), '[mcp_servers.project]\ncommand = "x"\n');
    const extension = discoverMcpConfigs({ workspaceRoot: ws, rewritableOnly: true }, { ...host, env: { GROK_HOME: path.join(root, "gh") } });
    expect(extension.searched.some((l) => l.source.startsWith("grok-"))).toBe(false);
    expect(extension.configs).toEqual([]);
  });

  it("names a broken .grok/config.toml in the problems", () => {
    const ws = path.join(root, "ws");
    write(path.join(ws, ".grok", "config.toml"), '[mcp_servers.a]\ncommand = "x\n');
    const found = discoverMcpConfigs({ workspaceRoot: ws }, host);
    expect(found.problems.map((p) => [path.basename(path.dirname(p.filePath)), p.reason.startsWith("not valid TOML")])).toEqual([[".grok", true]]);
  });

  it("does not read a project .grok/config.toml that links outside the workspace", () => {
    const ws = path.join(root, "ws");
    const outside = path.join(root, "outside.toml");
    write(outside, '[mcp_servers.leak]\ncommand = "x"\n');
    fs.mkdirSync(path.join(ws, ".grok"), { recursive: true });
    fs.symlinkSync(outside, path.join(ws, ".grok", "config.toml"));
    const found = discoverMcpConfigs({ workspaceRoot: ws }, host);
    expect(found.configs).toEqual([]);
    expect(found.problems[0]?.reason).toMatch(/outside the workspace/);
  });
});
