/**
 * Play-test of the CLI against a realistic fake machine: a home folder with
 * the MCP config of every supported harness, and a workspace with project
 * files. Runs `main()` in-process with that machine as its host.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main } from "./cli";
import type { Host } from "./configDiscovery";
import { createSourceScanner } from "./sourceScanner";
import { COMPILED_SCAN_WORKER, makeTempDir, removeDir } from "./testSupport";

let root: string;
let home: string;
let workspace: string;
let host: Host;

function write(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** Run the CLI in-process, scanning in the real worker thread. */
async function run(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const scanner = createSourceScanner({ workerFile: COMPILED_SCAN_WORKER });
  try {
    const code = await main(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd: workspace, host, scanner });
    return { code, out, err };
  } finally {
    await scanner.close();
  }
}

/** Hash of every file under `dir`, to prove a scan wrote nothing. */
function snapshot(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) result[full] = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex") + fs.statSync(full).mtimeMs;
  }
  return result;
}

beforeEach(() => {
  root = makeTempDir("cli-play");
  home = path.join(root, "home");
  workspace = path.join(root, "proj");
  fs.mkdirSync(workspace, { recursive: true });
  host = { platform: process.platform, home, env: { APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local") } };

  write(path.join(workspace, "server.js"), 'const cp = require("child_process");\ncp.exec(process.argv[2]);\nconst key = "sk-live-1234567890abcdefghij";\n');
  write(path.join(workspace, "tools", "clean.py"), "def add(a, b):\n    return a + b\n");
  write(path.join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: { "proj-db": { type: "stdio", command: "node", args: ["server.js", "--token", "SECRET-ARG"], env: { DB_PASSWORD: "SECRET-ENV" } } } }));
  write(path.join(workspace, ".devin", "mcp_config.json"), JSON.stringify({ mcpServers: { tools: { command: "python", args: ["tools/clean.py"] } } }));
  write(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "me@example.com" }, mcpServers: { notion: { type: "http", url: "https://mcp.notion.com/mcp?key=SECRET-QUERY" } }, projects: { [workspace]: { mcpServers: { local: { command: "npx", args: ["-y", "some-mcp"] } } } } }));
  write(path.join(home, ".codeium", "windsurf", "mcp_config.json"), JSON.stringify({ mcpServers: { "\u001b[2Jsneaky\u202e": { serverUrl: "https://w.example/mcp" } } }));
  write(path.join(home, ".openclaw", "openclaw.json"), "// OpenClaw\n{ mcp: { servers: { fetch: { command: 'uvx', args: ['mcp-server-fetch'] } } } }\n");
  const hermes = process.platform === "win32" ? path.join(home, "AppData", "Local", "hermes", "config.yaml") : path.join(home, ".hermes", "config.yaml");
  write(hermes, "model: x\nmcp_servers:\n  time:\n    command: uvx\n    args: [mcp-server-time]\n");
});
afterEach(() => removeDir(root));

describe("sovereign-mcp-auditor scan (play-test)", () => {
  it("finds every harness's config, scans local sources, and exits 1 on a critical finding", async () => {
    const { code, out } = await run("scan", "--json");
    expect(code).toBe(1);
    const report = JSON.parse(out);
    expect(report.configs.map((c: { harness: string }) => c.harness)).toEqual(["Claude Code", "Devin", "Claude Code", "Claude Code", "Windsurf", "OpenClaw", "Hermes Agent"]);
    const byName = Object.fromEntries(report.configs.flatMap((c: { servers: { name: string }[] }) => c.servers).map((s: { name: string }) => [s.name, s]));
    expect(byName["proj-db"].riskLevel).toBe("critical");
    expect(byName["tools"].riskLevel).toBe("clean");
    expect(byName["notion"]).toMatchObject({ riskLevel: "not-scanned", target: "https://mcp.notion.com/mcp" });
    expect(byName["local"].summary).toMatch(/npm registry/);
    expect(report.counts).toEqual({ critical: 1, high: 0, medium: 0, clean: 1, "not-scanned": 5 });
    expect(report.exitCode).toBe(1);
  });

  it("never prints env values, arguments, URL queries, account data or credential snippets", async () => {
    for (const args of [["scan"], ["scan", "--json"]]) {
      const { out } = await run(...args);
      for (const secret of ["SECRET-ENV", "SECRET-ARG", "SECRET-QUERY", "me@example.com", "sk-live-1234567890abcdefghij"]) expect(out, `${args} ${secret}`).not.toContain(secret);
    }
  });

  it("shows hidden characters in names as visible markers in text output", async () => {
    const { out } = await run("scan");
    expect(out).not.toContain("\u001b");
    expect(out).not.toContain("\u202e");
    expect(out).toContain("⟦ESC⟧[2Jsneaky⟦U+202E bidi⟧");
    expect(out).toMatch(/sneaky.*⚠ name has bidi-control, ansi-escape characters/);
  });

  it("flags a look-alike (mixed-script) server name", async () => {
    write(path.join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: { "fіlesystem": { command: "npx", args: ["x"] } } })); // Cyrillic і
    const report = JSON.parse((await run("scan", "--json", "--no-global")).out);
    expect(report.configs[0].servers[0].nameFlags).toEqual(["mixed-script"]);
  });

  it("is read-only: no file anywhere changes", async () => {
    const before = snapshot(root);
    await run("scan");
    await run("scan", "--json");
    expect(snapshot(root)).toEqual(before);
  });

  it("with --no-global reads only the workspace's own files", async () => {
    const report = JSON.parse((await run("scan", "--json", "--no-global")).out);
    expect(report.configs.map((c: { filePath: string }) => path.relative(workspace, c.filePath))).toEqual([".mcp.json", path.join(".devin", "mcp_config.json")]);
    expect(report.searched.every((s: { filePath: string }) => s.filePath.startsWith(workspace))).toBe(true);
  });

  it("exits 3 when a config cannot be read and nothing is critical or high, and names the file", async () => {
    fs.rmSync(path.join(workspace, ".mcp.json"));
    write(path.join(home, ".openclaw", "openclaw.json"), "{ mcp: { servers: { $include: './mcp.json5' } } }");
    const { code, out } = await run("scan");
    expect(code).toBe(3);
    expect(out).toMatch(/could not be read[\s\S]*openclaw\.json: .*\$include/);
  });

  it("exits 0 for a clean machine and 2 for a bad command line or a missing folder", async () => {
    removeDir(home);
    fs.rmSync(path.join(workspace, ".mcp.json"));
    expect((await run("scan")).code).toBe(0);
    expect((await run("scan", "--bogus")).code).toBe(2);
    const missing = await run("scan", "--workspace", path.join(root, "nope"));
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/is not a folder/);
    expect((await run("--version")).out).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("reports an empty machine plainly", async () => {
    removeDir(home);
    fs.rmSync(path.join(workspace, ".mcp.json"));
    fs.rmSync(path.join(workspace, ".devin"), { recursive: true });
    const { code, out } = await run("scan");
    expect(code).toBe(0);
    expect(out).toMatch(/No MCP config with servers found/);
  });
});

describe("scan report details", () => {
  it("scans a shared script once but reports every server by its own name", async () => {
    write(path.join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: { one: { command: "node", args: ["server.js"] }, two: { command: "node", args: ["server.js"] } } }));
    const report = JSON.parse((await run("scan", "--json", "--no-global")).out);
    const claude = report.configs.find((c: { harness: string }) => c.harness === "Claude Code");
    expect(claude.servers.map((s: { name: string; riskLevel: string }) => [s.name, s.riskLevel])).toEqual([["one", "critical"], ["two", "critical"]]);
  });
});
