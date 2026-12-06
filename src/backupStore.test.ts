import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  backupContainsProxyLayer,
  createBackup,
  listBackups,
  metaPathFor,
  newestBackupMatches,
  newestMatchingBackup,
} from "./backupStore";
import { makeTempDir, proxiedEntry, readJson, removeDir, writeJson } from "./testSupport";

let dir: string;
let backups: string;

beforeEach(() => {
  dir = makeTempDir("backup");
  backups = path.join(dir, "backups");
});
afterEach(() => removeDir(dir));

describe("createBackup", () => {
  it("copies the file byte for byte and writes sidecar metadata", () => {
    const file = path.join(dir, "mcp.json");
    const original = '{ "mcpServers":   {"a": {"command":"npx"}}}\n'; // odd spacing must survive
    fs.writeFileSync(file, original);

    const backupPath = createBackup(backups, "cursor-mcp", file, new Date("2026-01-02T03:04:05.678Z"));

    expect(fs.readFileSync(backupPath, "utf-8")).toBe(original);
    expect(path.basename(backupPath)).toBe("cursor-mcp-backup-2026-01-02T03-04-05-678Z.json");
    expect(readJson(metaPathFor(backupPath))).toEqual({
      source: "cursor-mcp",
      originalPath: path.resolve(file),
      createdAt: "2026-01-02T03:04:05.678Z",
    });
  });

  it("throws when the source file does not exist", () => {
    expect(() => createBackup(backups, "cursor-mcp", path.join(dir, "missing.json"))).toThrow();
  });
});

describe("listBackups", () => {
  it("returns [] for a missing directory", () => {
    expect(listBackups(path.join(dir, "nope"))).toEqual([]);
  });

  it("skips backups with no or corrupt metadata, and lists the rest oldest first", () => {
    const file = writeJson(dir, "a.json", { mcpServers: {} });
    const first = createBackup(backups, "cursor-mcp", file, new Date("2026-01-01T00:00:00.000Z"));
    const second = createBackup(backups, "claude-desktop", file, new Date("2026-01-02T00:00:00.000Z"));
    const orphan = createBackup(backups, "vscode-settings", file, new Date("2026-01-03T00:00:00.000Z"));
    fs.unlinkSync(metaPathFor(orphan));
    const corrupt = createBackup(backups, "cursor-mcp", file, new Date("2026-01-04T00:00:00.000Z"));
    fs.writeFileSync(metaPathFor(corrupt), "{ not json");

    expect(listBackups(backups).map((r) => r.backupPath)).toEqual([first, second]);
  });
});

describe("backupContainsProxyLayer", () => {
  it("detects a proxy entry at any depth and ignores plain or invalid text", () => {
    const wrapped = JSON.stringify({ mcp: { servers: { a: proxiedEntry("a", "npx", []) } } });
    expect(backupContainsProxyLayer(wrapped)).toBe(true);
    expect(backupContainsProxyLayer(JSON.stringify({ mcpServers: { a: { command: "npx" } } }))).toBe(false);
    expect(backupContainsProxyLayer("not json")).toBe(false);
  });
});

describe("newestBackupMatches", () => {
  it("is true only while the file is unchanged since its newest backup", () => {
    const file = writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx" } } });
    expect(newestBackupMatches(backups, "cursor-mcp", file)).toBe(false);

    createBackup(backups, "cursor-mcp", file);
    expect(newestBackupMatches(backups, "cursor-mcp", file)).toBe(true);
    expect(newestBackupMatches(backups, "claude-desktop", file)).toBe(false);

    fs.writeFileSync(file, "changed");
    expect(newestBackupMatches(backups, "cursor-mcp", file)).toBe(false);
  });
});

describe("newestMatchingBackup", () => {
  it("returns the newest backup only while it matches the file", () => {
    const file = writeJson(dir, "mcp.json", { mcpServers: { a: { command: "npx" } } });
    createBackup(backups, "cursor-mcp", file, new Date("2026-01-01T00:00:00.000Z"));
    const newest = createBackup(backups, "cursor-mcp", file, new Date("2026-01-02T00:00:00.000Z"));
    expect(newestMatchingBackup(backups, "cursor-mcp", file)).toBe(newest);
    expect(newestMatchingBackup(backups, "vscode-mcp", file)).toBeUndefined();
    fs.writeFileSync(file, "changed");
    expect(newestMatchingBackup(backups, "cursor-mcp", file)).toBeUndefined();
  });
});
