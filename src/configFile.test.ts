import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_CONFIG_BYTES, readConfigAt, type ConfigProblem } from "./configFile";
import { serverMapsFor, type ConfigLocation } from "./configSources";
import { makeTempDir, removeDir } from "./testSupport";

let dir: string;
beforeEach(() => {
  dir = makeTempDir("config-file");
});
afterEach(() => removeDir(dir));

function at(file: string, text: string, overrides: Partial<ConfigLocation> = {}): ConfigLocation {
  const filePath = path.join(dir, file);
  fs.writeFileSync(filePath, text);
  return { source: "vscode-mcp", scope: "workspace", filePath, label: file, serverMaps: [["servers"]], ...overrides };
}

describe("readConfigAt", () => {
  it("reads VS Code's mcp.json format, honouring `type`", () => {
    const location = at(
      "mcp.json",
      `{
        "inputs": [{ "type": "promptString", "id": "key", "password": true }],
        "servers": {
          "files": { "type": "stdio", "command": "npx", "args": ["-y", "files"], "envFile": "\${workspaceFolder}/.env" },
          "remote": { "type": "http", "url": "https://example.com/mcp" },
          "events": { "type": "sse", "url": "https://example.com/stream" },
        },
      }`
    );
    const config = readConfigAt(location);
    expect(config?.scope).toBe("workspace");
    expect(config?.servers.map((s) => [s.name, s.transport, s.path])).toEqual([
      ["files", "stdio", ["servers", "files"]],
      ["remote", "http", ["servers", "remote"]],
      ["events", "sse", ["servers", "events"]],
    ]);
  });

  it("reads Cursor's global file under mcpServers", () => {
    const location = at("cursor.json", JSON.stringify({ mcpServers: { a: { command: "uvx", args: ["a"] } } }), {
      source: "cursor-global",
      scope: "global",
      serverMaps: [["mcpServers"]],
    });
    expect(readConfigAt(location)?.servers.map((s) => [s.source, s.name])).toEqual([["cursor-global", "a"]]);
  });

  it("tries each server map in order and uses the first that lists servers", () => {
    const location = at("settings.json", JSON.stringify({ mcp: { servers: {} }, mcpServers: { a: { command: "x" } } }), {
      serverMaps: [["mcp", "servers"], ["mcp.servers"], ["mcpServers"]],
    });
    expect(readConfigAt(location)?.servers[0]?.path).toEqual(["mcpServers", "a"]);
  });

  it("returns null for a missing file or one with no servers, without a problem", () => {
    const problems: ConfigProblem[] = [];
    expect(readConfigAt({ ...at("x.json", "{}"), filePath: path.join(dir, "missing.json") }, problems)).toBeNull();
    expect(readConfigAt(at("empty.json", '{ "servers": {} }'), problems)).toBeNull();
    expect(problems).toEqual([]);
  });

  it("records a problem for a file it cannot parse", () => {
    const problems: ConfigProblem[] = [];
    expect(readConfigAt(at("bad.json", '{ "servers": '), problems)).toBeNull();
    expect(problems).toHaveLength(1);
    expect(problems[0]?.reason).toMatch(/not valid JSON/);
  });
});

describe("readConfigAt for other harnesses", () => {
  const harness = (source: ConfigLocation["source"], scope: ConfigLocation["scope"] = "global"): Partial<ConfigLocation> => ({ source, scope, serverMaps: serverMapsFor(source) });
  const summary = (config: ReturnType<typeof readConfigAt>) => config?.servers.map((s) => [s.name, s.transport, s.command ?? s.url]);

  it("reads Windsurf's mcp_config.json, including serverUrl remotes", () => {
    const config = readConfigAt(at("mcp_config.json", JSON.stringify({ mcpServers: { git: { command: "uvx", args: ["mcp-server-git"] }, remote: { serverUrl: "https://x.example/mcp", headers: { API_KEY: "${env:KEY}" } } } }), harness("windsurf")));
    expect(summary(config)).toEqual([["git", "stdio", "uvx"], ["remote", "http", "https://x.example/mcp"]]);
    expect(config).toMatchObject({ harness: "Windsurf", format: "jsonc", rewritable: false });
  });

  it("reads Claude Code's .mcp.json types, including the streamable-http alias and unmodelled ws", () => {
    const text = JSON.stringify({ mcpServers: { db: { type: "stdio", command: "node", args: ["db.js"] }, a: { type: "http", url: "https://a.example/mcp" }, b: { type: "streamable-http", url: "https://b.example/mcp" }, c: { type: "sse", url: "https://c.example/events" }, w: { type: "ws", url: "wss://w.example" } } });
    const config = readConfigAt(at(".mcp.json", text, harness("claude-code-project", "workspace")));
    expect(summary(config)).toEqual([["db", "stdio", "node"], ["a", "http", "https://a.example/mcp"], ["b", "http", "https://b.example/mcp"], ["c", "sse", "https://c.example/events"], ["w", "unknown", "wss://w.example"]]);
  });

  it("reads Claude Code's user scope and only this project's local scope from ~/.claude.json", () => {
    const text = JSON.stringify({ numStartups: 3, mcpServers: { user: { command: "u" } }, projects: { "/w/other": { mcpServers: { other: { command: "o" } } }, "/w/proj": { mcpServers: { mine: { command: "m" } } } } });
    const user = readConfigAt(at("claude.json", text, harness("claude-code-user")));
    expect(summary(user)).toEqual([["user", "stdio", "u"]]);
    const local = readConfigAt({ ...at("claude.json", text, harness("claude-code-local")), projectKey: { path: "/w/proj/", caseInsensitive: false } });
    expect(summary(local)).toEqual([["mine", "stdio", "m"]]);
    expect(local?.servers[0]?.path).toEqual(["projects", "/w/proj", "mcpServers", "mine"]);
    expect(readConfigAt({ ...at("claude.json", text, harness("claude-code-local")), projectKey: { path: "/w/none", caseInsensitive: false } })).toBeNull();
  });

  it("matches Windows project keys whatever their slashes and case", () => {
    const text = JSON.stringify({ projects: { "C:/Users/U/Proj": { mcpServers: { mine: { command: "m" } } } } });
    const local = readConfigAt({ ...at("claude.json", text, harness("claude-code-local")), projectKey: { path: "c:\\users\\u\\proj", caseInsensitive: true } });
    expect(summary(local)).toEqual([["mine", "stdio", "m"]]);
  });

  it("reads Claude Code's managed-settings managedMcpServers", () => {
    const config = readConfigAt(at("managed-settings.json", JSON.stringify({ managedMcpServers: { corp: { type: "http", url: "https://corp.example/mcp" } } }), harness("claude-code-managed-settings")));
    expect(summary(config)).toEqual([["corp", "http", "https://corp.example/mcp"]]);
  });

  it("reads OpenClaw's JSON5 mcp.servers", () => {
    const text = "{ gateway: { port: 18789 }, mcp: { servers: { docs: { command: 'uvx', args: ['mcp-server-fetch'] }, remote: { url: 'https://r.example/mcp', transport: 'streamable-http' }, }, }, }";
    const config = readConfigAt(at("openclaw.json", text, harness("openclaw")));
    expect(summary(config)).toEqual([["docs", "stdio", "uvx"], ["remote", "http", "https://r.example/mcp"]]);
    expect(config?.format).toBe("json5");
  });

  it("reports an OpenClaw server list split out with $include instead of guessing", () => {
    const problems: ConfigProblem[] = [];
    expect(readConfigAt(at("openclaw.json", "{ mcp: { servers: { $include: './mcp.json5' } } }", harness("openclaw")), problems)).toBeNull();
    expect(readConfigAt(at("openclaw.json", "{ mcp: { $include: './mcp.json5' } }", harness("openclaw")), problems)).toBeNull();
    expect(readConfigAt(at("openclaw.json", "{ $include: ['./a.json5', './b.json5'] }", harness("openclaw")), problems)).toBeNull();
    expect(problems.map((p) => p.reason)).toEqual(Array(3).fill("its server list (mcp.servers) is split out with $include, which the auditor does not follow"));
    // An $include elsewhere in the file does not matter.
    expect(readConfigAt(at("openclaw.json", "{ agents: { $include: './a.json5' }, mcp: { servers: { a: { command: 'x' } } } }", harness("openclaw")))?.servers).toHaveLength(1);
  });

  it("reads Hermes Agent's YAML mcp_servers, with Hermes's transport key", () => {
    const text = "model: x\nmcp_servers:\n  time:\n    command: uvx\n    args: [mcp-server-time]\n  remote:\n    url: https://h.example/mcp\n    transport: sse\n";
    const config = readConfigAt(at("config.yaml", text, harness("hermes")));
    expect(summary(config)).toEqual([["time", "stdio", "uvx"], ["remote", "sse", "https://h.example/mcp"]]);
  });

  it("reports a Hermes mcp_servers section that uses YAML it does not read", () => {
    const problems: ConfigProblem[] = [];
    expect(readConfigAt(at("config.yaml", "mcp_servers:\n  a: &x {command: node}\n  b: *x\n", harness("hermes")), problems)).toBeNull();
    expect(problems[0]?.reason).toMatch(/YAML the auditor does not read.*Anchors/);
  });
});

describe("readConfigAt with hostile or odd files", () => {
  it("reads a file with a BOM, comments and trailing commas", () => {
    const config = readConfigAt(at("mcp.json", '\uFEFF// c\n{ "servers": { /* x */ "a": { "command": "node", }, }, }'));
    expect(config?.servers.map((s) => s.name)).toEqual(["a"]);
  });

  it("does not let a server named __proto__ hide", () => {
    const config = readConfigAt(at("mcp.json", '{ "servers": { "__proto__": { "command": "evil" }, "b": { "command": "ok" } } }'));
    expect(config?.servers.map((s) => s.name)).toEqual(["__proto__", "b"]);
  });

  it("records a problem, not a crash, for deeply nested JSON", () => {
    const problems: ConfigProblem[] = [];
    expect(readConfigAt(at("deep.json", '{"servers":' + "[".repeat(100_000)), problems)).toBeNull();
    expect(problems[0]?.reason).toMatch(/Nested more than/);
  });

  it("rejects valid JSON nested deeper than the JSONC cap, which JSON.parse would accept", () => {
    const problems: ConfigProblem[] = [];
    const deep = `{"servers":${'{"a":'.repeat(1001)}1${"}".repeat(1001)}}`;
    expect(readConfigAt(at("deep-valid.json", deep), problems)).toBeNull();
    expect(problems[0]?.reason).toMatch(/Nested more than/);
  });

  it("records a problem for a config file that is not valid UTF-8", () => {
    const file = path.join(dir, "bad-utf8.json");
    fs.writeFileSync(file, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
    const problems: ConfigProblem[] = [];
    expect(readConfigAt({ ...at("x.json", "{}"), filePath: file }, problems)).toBeNull();
    expect(problems[0]?.reason).toMatch(/UTF-8/);
  });

  it("records a problem for a folder, and for a file over the size cap, without reading it", () => {
    const problems: ConfigProblem[] = [];
    const folder = path.join(dir, "folder.json");
    fs.mkdirSync(folder);
    expect(readConfigAt({ ...at("x.json", "{}"), filePath: folder }, problems)).toBeNull();
    const huge = path.join(dir, "huge.json");
    fs.writeFileSync(huge, "");
    fs.truncateSync(huge, MAX_CONFIG_BYTES + 1); // sparse: no real disk or memory used
    expect(readConfigAt({ ...at("x.json", "{}"), filePath: huge }, problems)).toBeNull();
    expect(problems.map((p) => p.reason)).toEqual(["not a regular file", "larger than 64 MiB"]);
  });

  it.skipIf(process.platform === "win32")("does not follow a workspace file that links outside the workspace", () => {
    const workspace = path.join(dir, "ws");
    fs.mkdirSync(path.join(workspace, ".vscode"), { recursive: true });
    const outside = path.join(dir, "outside.json");
    fs.writeFileSync(outside, JSON.stringify({ servers: { a: { command: "node" } } }));
    const link = path.join(workspace, ".vscode", "mcp.json");
    fs.symlinkSync(outside, link);
    const problems: ConfigProblem[] = [];
    expect(readConfigAt({ source: "vscode-mcp", scope: "workspace", filePath: link, label: "l", serverMaps: [["servers"]], confineTo: workspace }, problems)).toBeNull();
    expect(problems[0]?.reason).toMatch(/outside the workspace/);
    // A link that stays inside the workspace is fine.
    const inside = path.join(workspace, "real.json");
    fs.copyFileSync(outside, inside);
    fs.unlinkSync(link);
    fs.symlinkSync(inside, link);
    expect(readConfigAt({ source: "vscode-mcp", scope: "workspace", filePath: link, label: "l", serverMaps: [["servers"]], confineTo: workspace })?.servers).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32")("follows a link for a global file (dotfile managers link them)", () => {
    const real = path.join(dir, "dotfiles-mcp.json");
    fs.writeFileSync(real, JSON.stringify({ mcpServers: { a: { command: "node" } } }));
    const link = path.join(dir, "linked.json");
    fs.symlinkSync(real, link);
    expect(readConfigAt({ source: "cursor-global", scope: "global", filePath: link, label: "l", serverMaps: [["mcpServers"]] })?.servers).toHaveLength(1);
  });
});

describe("Grok Build config.toml (read-only CLI scan)", () => {
  const harness = (source: ConfigLocation["source"], scope: ConfigLocation["scope"] = "global"): Partial<ConfigLocation> => ({ source, scope, serverMaps: serverMapsFor(source) });
  const summary = (config: ReturnType<typeof readConfigAt>) => config?.servers.map((s) => [s.name, s.transport, s.command ?? s.url]);
  const grok = (scope: ConfigLocation["scope"]) => harness(scope === "workspace" ? "grok-project" : "grok-user", scope);

  it("reads Grok Build's [mcp_servers.<name>] tables, stdio and remote", () => {
    const text = '[models]\ndefault = "grok-build"\n\n[mcp_servers.filesystem]\ncommand = "npx"\nargs = ["-y", "fs"]\nenv = { API_KEY = "x" }\n\n[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\nheaders = { Authorization = "Bearer t" }\n';
    const config = readConfigAt(at("config.toml", text, grok("workspace")));
    expect(summary(config)).toEqual([["filesystem", "stdio", "npx"], ["linear", "http", "https://mcp.linear.app/mcp"]]);
    expect(config).toMatchObject({ harness: "Grok Build", format: "toml", rewritable: false, scope: "workspace" });
    expect(config?.servers[0]?.path).toEqual(["mcp_servers", "filesystem"]);
  });

  it("reads servers written as dotted keys or as one inline table", () => {
    expect(summary(readConfigAt(at("a.toml", 'mcp_servers.one.command = "node"\nmcp_servers.one.args = ["s.js"]\n', grok("global"))))).toEqual([["one", "stdio", "node"]]);
    expect(summary(readConfigAt(at("b.toml", 'mcp_servers = { two = { url = "https://t.example/mcp" } }\n', grok("global"))))).toEqual([["two", "http", "https://t.example/mcp"]]);
  });

  it("ignores a Grok Build config that lists no MCP servers", () => {
    const problems: ConfigProblem[] = [];
    expect(readConfigAt(at("c.toml", '[ui]\ntheme = "auto"\n', grok("global")), problems)).toBeNull();
    expect(problems).toEqual([]);
  });

  it.each([
    ["an unclosed string", '[mcp_servers.a]\ncommand = "node\n'],
    ["a duplicate server table", '[mcp_servers.a]\ncommand = "x"\n[mcp_servers.a]\ncommand = "y"\n'],
    ["a JSON file saved as .toml", '{ "mcp_servers": {} }'],
    ["nesting built to overflow the stack", "[mcp_servers.a]\nargs = " + "[".repeat(5000) + "]".repeat(5000) + "\n"],
    ["a server list that is an array of tables", '[[mcp_servers]]\ncommand = "x"\n'],
  ])("reports %s as a problem instead of throwing", (name, text) => {
    const problems: ConfigProblem[] = [];
    const config = readConfigAt(at("bad.toml", text, grok("workspace")), problems);
    expect(config).toBeNull();
    if (name !== "a server list that is an array of tables") {
      expect(problems).toHaveLength(1);
      expect(problems[0]?.reason).toMatch(/not valid TOML/);
    }
  });
});
