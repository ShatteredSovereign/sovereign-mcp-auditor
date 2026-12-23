import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readConfigAt, type McpConfig, type McpServerConfig } from "./configFile";
import type { McpConfigSource } from "./configSources";
import { restoreSessionFile, rewriteForProxy, unwrapLeftovers, type ProxyConfig, type RewriteResult } from "./configWriter";
import { hashText, type SessionFile } from "./session";
import { listBackups } from "./backupStore";
import { parseJsonc } from "./jsonc";
import { makeTempDir, proxiedEntry, readJson, removeDir, writeJson } from "./testSupport";

type Servers = Record<string, Record<string, unknown>>;

let dir: string;
let backups: string;
const proxy: ProxyConfig = { proxyScriptPath: "/ext/src/mcpProxy.js", ipcSocketPath: "/tmp/auditor.sock" };

beforeEach(() => {
  dir = makeTempDir("writer");
  backups = path.join(dir, "backups");
});
afterEach(() => removeDir(dir));

/** Build the McpConfig the reader would produce for a file made of `mcpServers`-style entries. */
function configFor(file: string, source: McpConfigSource, mapKey = "mcpServers"): McpConfig {
  const text = fs.readFileSync(file, "utf-8");
  const raw = parseJsonc(text) as Record<string, unknown>;
  const entries = raw[mapKey] as Servers;
  const servers: McpServerConfig[] = Object.entries(entries).map(([name, entry]) => ({
    name,
    transport: typeof entry.url === "string" ? "http" : "stdio",
    ...(typeof entry.command === "string" ? { command: entry.command } : {}),
    ...(Array.isArray(entry.args) ? { args: entry.args as string[] } : {}),
    ...(entry.env !== undefined ? { env: entry.env as Record<string, string> } : {}),
    ...(typeof entry.url === "string" ? { url: entry.url } : {}),
    source,
    raw: entry,
    path: [mapKey, name],
  }));
  return { servers, filePath: file, source, scope: "workspace", label: source, harness: "test", format: "jsonc", rewritable: true, raw, text };
}

/** The journal record enabling would write for `config` after `result`. */
function journalled(config: McpConfig, result: RewriteResult): SessionFile {
  return { path: config.filePath, source: config.source, ...(result.backupPath !== undefined ? { backupPath: result.backupPath } : {}), writtenHash: result.writtenHash as string };
}
const nobodyElse = (): boolean => false;

describe("rewriteForProxy", () => {
  it("backs up first, wraps stdio servers, keeps extra fields and leaves http servers alone", async () => {
    const file = writeJson(dir, "mcp.json", {
      theme: "dark",
      mcpServers: {
        files: { command: "npx", args: ["-y", "files"], env: { TOKEN: "x" }, autoApprove: ["read"] },
        remote: { url: "https://example.com/mcp" },
      },
    });
    const original = fs.readFileSync(file, "utf-8");

    const result = await rewriteForProxy(configFor(file, "cursor-mcp"), proxy, backups);

    expect(result.success).toBe(true);
    expect(result.rewrittenServers).toEqual(["files"]);
    expect(fs.readFileSync(result.backupPath as string, "utf-8")).toBe(original);

    const written = readJson(file);
    const servers = written.mcpServers as Servers;
    expect(written.theme).toBe("dark");
    expect(servers.remote).toEqual({ url: "https://example.com/mcp" });
    expect(servers.files?.command).toBe("node");
    expect(servers.files?.autoApprove).toEqual(["read"]);
    expect(servers.files?.env).toEqual({ TOKEN: "x" });
    expect(servers.files?._sovereign_original).toEqual({ command: "npx", args: ["-y", "files"] });
    expect((servers.files?.args as string[])[0]).toBe(proxy.proxyScriptPath);
  });

  it("is idempotent: enabling twice adds no proxy layer and no second backup", async () => {
    const file = writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx", args: ["a"] } } });
    await rewriteForProxy(configFor(file, "cursor-mcp"), proxy, backups);
    const once = fs.readFileSync(file, "utf-8");

    const second = await rewriteForProxy(configFor(file, "cursor-mcp"), proxy, backups);

    expect(second.success).toBe(true);
    expect(second.backupPath).toBeUndefined();
    expect(fs.readFileSync(file, "utf-8")).toBe(once);
    expect(listBackups(backups)).toHaveLength(1);
  });

  it("fails without touching the config when the backup cannot be written", async () => {
    const file = writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx" } } });
    const before = fs.readFileSync(file, "utf-8");
    const blocker = path.join(dir, "blocked");
    fs.writeFileSync(blocker, "a file where the backup directory should be");

    const result = await rewriteForProxy(configFor(file, "cursor-mcp"), proxy, path.join(blocker, "backups"));

    expect(result.success).toBe(false);
    expect(result.error).toContain("Failed to create backup");
    expect(fs.readFileSync(file, "utf-8")).toBe(before);
  });

  it("rewrites a Cursor file that lists servers at the top level in place", async () => {
    const file = writeJson(dir, "mcp.json", { files: { command: "npx", args: ["files"] } });
    const raw = readJson(file);
    const config: McpConfig = {
      servers: [{ name: "files", transport: "stdio", command: "npx", args: ["files"], source: "cursor-mcp", raw: raw.files, path: ["files"] }],
      filePath: file,
      source: "cursor-mcp",
      scope: "workspace",
      label: "Cursor workspace mcp.json",
      harness: "Cursor",
      format: "jsonc",
      rewritable: true,
      raw,
      text: fs.readFileSync(file, "utf-8"),
    };

    await rewriteForProxy(config, proxy, backups);

    const written = readJson(file);
    expect(written.mcpServers).toBeUndefined();
    expect((written.files as Record<string, unknown>).command).toBe("node");
  });

  it("writes VS Code `mcp.servers` entries under the same key", async () => {
    const file = writeJson(dir, "settings.json", { "editor.tabSize": 2, "mcp.servers": { s: { command: "uvx", args: ["s"] } } });

    await rewriteForProxy(configFor(file, "vscode-settings", "mcp.servers"), proxy, backups);

    const written = readJson(file);
    expect(written["editor.tabSize"]).toBe(2);
    expect((written["mcp.servers"] as Servers).s?.command).toBe("node");
    expect(written.mcpServers).toBeUndefined();
  });
});

describe("rewriteForProxy with JSONC files", () => {
  const SETTINGS = `// User settings
{
  "editor.tabSize": 4, // keep this comment
  /* the MCP block */
  "mcp.servers": {
    "s": { "command": "uvx", "args": ["s"] }, // trailing comma follows
  },
}
`;

  it("rewrites only the server entry and keeps comments and trailing commas elsewhere", async () => {
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, SETTINGS);

    const result = await rewriteForProxy(configFor(file, "vscode-settings", "mcp.servers"), proxy, backups);

    expect(result.success).toBe(true);
    const text = fs.readFileSync(file, "utf-8");
    expect(text.startsWith("// User settings\n{\n  \"editor.tabSize\": 4, // keep this comment\n  /* the MCP block */\n")).toBe(true);
    expect(text).toContain("}, // trailing comma follows\n  },\n}\n");
    const servers = (parseJsonc(text) as Record<string, Servers>)["mcp.servers"];
    expect(servers?.s?.command).toBe("node");
    expect(fs.readFileSync(result.backupPath as string, "utf-8")).toBe(SETTINGS);
  });

  it("restores the commented original byte for byte", async () => {
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, SETTINGS);
    const config = configFor(file, "vscode-settings", "mcp.servers");
    const result = await rewriteForProxy(config, proxy, backups);

    expect(restoreSessionFile(journalled(config, result), nobodyElse).status).toBe("restored");

    expect(fs.readFileSync(file, "utf-8")).toBe(SETTINGS);
  });

  it("unwraps in place without backups and still keeps the comments", async () => {
    const file = path.join(dir, "mcp.json");
    const entry = JSON.stringify(proxiedEntry("a", "npx", ["a"]));
    fs.writeFileSync(file, `{\n  // my servers\n  "mcpServers": {\n    "a": ${entry},\n  },\n}\n`);

    const outcome = unwrapLeftovers(configFor(file, "cursor-mcp"), nobodyElse);

    expect(outcome).toEqual({ path: file, status: "unwrapped", detail: "a" });
    const text = fs.readFileSync(file, "utf-8");
    expect(text).toContain("// my servers");
    expect((parseJsonc(text) as Record<string, Servers>).mcpServers?.a).toEqual({ command: "npx", args: ["a"] });
  });

  it("does not overwrite a file that changed on disk after it was read", async () => {
    const file = writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx", args: ["a"] } } });
    const config = configFor(file, "cursor-mcp");
    const edited = JSON.stringify({ mcpServers: { a: { command: "npx", args: ["a"] }, b: { command: "uvx" } } });
    fs.writeFileSync(file, edited);

    const result = await rewriteForProxy(config, proxy, backups);

    expect(result.success).toBe(false);
    expect(result.error).toContain("changed on disk");
    expect(fs.readFileSync(file, "utf-8")).toBe(edited);
  });
});

describe("rewriteForProxy with configs from readConfigAt", () => {
  it("wraps a VS Code mcp.json under `servers`, leaves http entries alone, and restores it", async () => {
    const file = path.join(dir, "mcp.json");
    const text = [
      "{",
      "  // VS Code's own format",
      '  "inputs": [{ "id": "token", "type": "promptString" }],',
      '  "servers": {',
      '    "files": { "type": "stdio", "command": "npx", "args": ["-y", "files", "${workspaceFolder}"] },',
      '    "remote": { "type": "http", "url": "https://example.com/mcp" },',
      "  },",
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(file, text);
    const config = readConfigAt({ source: "vscode-mcp", scope: "workspace", filePath: file, label: "VS Code workspace mcp.json", serverMaps: [["servers"]] });
    if (!config) throw new Error("not read");
    expect(config?.servers.map((s) => [s.name, s.transport])).toEqual([["files", "stdio"], ["remote", "http"]]);

    const result = await rewriteForProxy(config, proxy, backups);
    expect(result.rewrittenServers).toEqual(["files"]);
    const written = fs.readFileSync(file, "utf-8");
    expect(written).toContain("// VS Code's own format");
    const servers = (parseJsonc(written) as { servers: Servers }).servers;
    expect(servers.files?.command).toBe("node");
    expect(servers.files?.type).toBe("stdio");
    expect(servers.remote).toEqual({ type: "http", url: "https://example.com/mcp" });

    restoreSessionFile(journalled(config, result), nobodyElse);
    expect(fs.readFileSync(file, "utf-8")).toBe(text);
  });

  it("wraps servers nested as `mcp: { servers }` in settings.json", async () => {
    const file = writeJson(dir, "settings.json", { "editor.tabSize": 2, mcp: { servers: { files: { command: "uvx", args: ["files"] } } } });
    const config = readConfigAt({
      source: "vscode-settings",
      scope: "workspace",
      filePath: file,
      label: "settings",
      serverMaps: [["mcp", "servers"], ["mcp.servers"], ["mcpServers"]],
    });
    expect(config?.servers[0]?.path).toEqual(["mcp", "servers", "files"]);

    await rewriteForProxy(config as McpConfig, proxy, backups);
    const written = readJson(file) as { mcp: { servers: Servers } };
    expect(written.mcp.servers.files?.command).toBe("node");
    expect(written["editor.tabSize" as keyof typeof written]).toBe(2);
  });
});

describe("restoreSessionFile", () => {
  it("round-trips every kind of file byte for byte", async () => {
    const files = [
      configFor(writeJson(dir, "cursor/mcp.json", { mcpServers: { a: { command: "npx", args: ["a"] } } }), "cursor-mcp"),
      configFor(writeJson(dir, "claude/claude_desktop_config.json", { mcpServers: { b: { command: "node", args: ["b.js"] } } }), "claude-desktop"),
      configFor(writeJson(dir, "vscode/settings.json", { "mcp.servers": { c: { command: "uvx", args: ["c"] } } }), "vscode-settings", "mcp.servers"),
      configFor(writeJson(dir, "vscode/mcp.json", { servers: { d: { type: "stdio", command: "uvx", args: ["d"] } } }), "vscode-mcp", "servers"),
      configFor(writeJson(dir, "home/.cursor/mcp.json", { mcpServers: { e: { command: "npx", args: ["e"] } } }), "cursor-global"),
    ];
    const records: SessionFile[] = [];
    for (const config of files) records.push(journalled(config, await rewriteForProxy(config, proxy, backups)));

    const outcomes = records.map((r) => restoreSessionFile(r, nobodyElse));

    expect(outcomes.map((o) => o.status)).toEqual(["restored", "restored", "restored", "restored", "restored"]);
    expect(files.map((c) => fs.readFileSync(c.filePath, "utf-8"))).toEqual(files.map((c) => c.text));
  });

  it("keeps an edit made while monitoring was on, removing only the proxy entries", async () => {
    const config = configFor(writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx", args: ["a"] } } }), "cursor-mcp");
    const record = journalled(config, await rewriteForProxy(config, proxy, backups));
    const edited = readJson(config.filePath) as { mcpServers: Servers };
    edited.mcpServers.added = { command: "uvx", args: ["new"] };
    fs.writeFileSync(config.filePath, JSON.stringify(edited, null, 2));

    expect(restoreSessionFile(record, nobodyElse)).toMatchObject({ status: "unwrapped", detail: "a" });
    expect(readJson(config.filePath)).toEqual({ mcpServers: { a: { command: "npx", args: ["a"] }, added: { command: "uvx", args: ["new"] } } });
  });

  it("reports a file that no longer exists as missing", async () => {
    const config = configFor(writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx" } } }), "cursor-mcp");
    const record = journalled(config, await rewriteForProxy(config, proxy, backups));
    fs.rmSync(config.filePath);
    expect(restoreSessionFile(record, nobodyElse).status).toBe("missing");
  });

  it("unwraps in place when the backup is gone", async () => {
    const config = configFor(writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx", args: ["a"] } } }), "cursor-mcp");
    const result = await rewriteForProxy(config, proxy, backups);
    fs.rmSync(result.backupPath as string);
    expect(restoreSessionFile(journalled(config, result), nobodyElse).status).toBe("unwrapped");
    expect(readJson(config.filePath)).toEqual({ mcpServers: { a: { command: "npx", args: ["a"] } } });
  });

  it("leaves entries that belong to another running window alone", () => {
    const other = { command: "node", args: ["/ext/src/mcpProxy.js", "--server", "b", "--ipc", "/tmp/other.sock", "--", "uvx", "b"] };
    const file = writeJson(dir, "mcp.json", { mcpServers: { a: proxiedEntry("a", "npx", ["a"]), b: other } });
    const record: SessionFile = { path: file, source: "cursor-mcp", writtenHash: hashText("not what is there now") };

    restoreSessionFile(record, (ipc) => ipc === "/tmp/other.sock");

    expect(readJson(file)).toEqual({ mcpServers: { a: { command: "npx", args: ["a"] }, b: other } });
  });

  it("also unwraps proxy entries that were already in the backup", async () => {
    const config = configFor(writeJson(dir, "mcp.json", { mcpServers: { old: proxiedEntry("old", "uvx", ["old"]), a: { command: "npx", args: ["a"] } } }), "cursor-mcp");
    const record = journalled(config, await rewriteForProxy(config, proxy, backups));

    expect(restoreSessionFile(record, nobodyElse).status).toBe("restored");
    expect(readJson(config.filePath)).toEqual({ mcpServers: { old: { command: "uvx", args: ["old"] }, a: { command: "npx", args: ["a"] } } });
  });
});

describe("unwrapLeftovers", () => {
  it("unwraps in place when there is no journal (0.1.x)", () => {
    const file = writeJson(dir, "mcp.json", { keep: 1, mcpServers: { a: proxiedEntry("a", "npx", ["a"]), b: { command: "node", args: ["b.js"] } } });
    expect(unwrapLeftovers(configFor(file, "cursor-mcp"), nobodyElse).status).toBe("unwrapped");
    expect(readJson(file)).toEqual({ keep: 1, mcpServers: { a: { command: "npx", args: ["a"] }, b: { command: "node", args: ["b.js"] } } });
  });

  it("leaves an unproxied config untouched", () => {
    const file = writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx", args: ["a"] } } });
    const before = fs.readFileSync(file, "utf-8");
    expect(unwrapLeftovers(configFor(file, "cursor-mcp"), nobodyElse).status).toBe("unchanged");
    expect(fs.readFileSync(file, "utf-8")).toBe(before);
  });
});
