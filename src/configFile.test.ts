import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readConfigAt, type ConfigProblem } from "./configFile";
import type { ConfigLocation } from "./configSources";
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
    expect(readConfigAt(location)?.servers[0].path).toEqual(["mcpServers", "a"]);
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
    expect(problems[0].reason).toMatch(/not valid JSON/);
  });
});
