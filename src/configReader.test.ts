import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lastConfigProblems, readAllMcpConfigs, setEditorUserDir, workspaceRoot } from "./configReader";
import { makeTempDir, removeDir } from "./testSupport";
import { ws } from "./testVscode";

let dir: string;
let home: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  dir = makeTempDir("config-reader");
  home = path.join(dir, "home");
  fs.mkdirSync(home);
  saved = { HOME: process.env["HOME"], USERPROFILE: process.env["USERPROFILE"] };
  process.env["HOME"] = home;
  process.env["USERPROFILE"] = home;
  ws.reset();
  setEditorUserDir(undefined);
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  removeDir(dir);
});

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

describe("configReader", () => {
  it("has no workspace root when no folder is open", () => {
    expect(workspaceRoot()).toBeUndefined();
    expect(readAllMcpConfigs()).toEqual([]);
    expect(lastConfigProblems()).toEqual([]);
  });

  it("reads the open workspace's rewritable files and the user-level files", () => {
    const root = path.join(dir, "ws");
    ws.folders = [{ uri: { fsPath: root } }];
    write(path.join(root, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { a: { command: "node" } } }));
    write(path.join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { g: { command: "node" } } }));
    expect(workspaceRoot()).toBe(root);
    expect(readAllMcpConfigs().map((c) => [c.source, c.servers[0]?.name])).toEqual([["cursor-mcp", "a"], ["cursor-global", "g"]]);
  });

  it("leaves the other harnesses' files, such as Grok Build's TOML, to the CLI", () => {
    const root = path.join(dir, "ws");
    ws.folders = [{ uri: { fsPath: root } }];
    write(path.join(root, ".grok", "config.toml"), '[mcp_servers.t]\ncommand = "x\n');
    write(path.join(home, ".grok", "config.toml"), '[mcp_servers.u]\ncommand = "x"\n');
    expect(readAllMcpConfigs()).toEqual([]);
    expect(lastConfigProblems()).toEqual([]);
  });

  it("uses the running editor's user directory when told where it is", () => {
    const userDir = path.join(dir, "Editor", "User");
    setEditorUserDir(userDir);
    write(path.join(userDir, "mcp.json"), JSON.stringify({ servers: { e: { command: "node" } } }));
    expect(readAllMcpConfigs().map((c) => [c.source, c.servers[0]?.name])).toEqual([["vscode-user-mcp", "e"]]);
  });

  it("remembers the files the last read had to skip, and forgets them on the next clean read", () => {
    const root = path.join(dir, "ws");
    ws.folders = [{ uri: { fsPath: root } }];
    write(path.join(root, ".vscode", "mcp.json"), "{ broken");
    expect(readAllMcpConfigs()).toEqual([]);
    expect(lastConfigProblems().map((p) => p.filePath)).toEqual([path.join(root, ".vscode", "mcp.json")]);
    write(path.join(root, ".vscode", "mcp.json"), JSON.stringify({ servers: {} }));
    readAllMcpConfigs();
    expect(lastConfigProblems()).toEqual([]);
  });
});
