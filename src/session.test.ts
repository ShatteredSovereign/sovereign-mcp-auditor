import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashText, isProcessAlive, journalPathFor, loadSessions, parseSession, removeJournal, saveSession, withFile, type Session } from "./session";
import { makeTempDir, removeDir } from "./testSupport";

let dir: string;
beforeEach(() => {
  dir = makeTempDir("session");
});
afterEach(() => removeDir(dir));

const base: Session = { version: 1, pid: 4242, startedAt: "2026-12-05T00:00:00.000Z", ipcPath: "/tmp/a.sock", files: [] };

describe("session journal", () => {
  it("saves and loads a journal, and leaves no temporary file behind", () => {
    const session = withFile(base, { path: "/w/.vscode/mcp.json", source: "vscode-mcp", backupPath: "/b/1.json", writtenHash: hashText("x") });
    const journal = saveSession(dir, session);
    expect(journal).toBe(journalPathFor(dir, 4242));
    expect(fs.readdirSync(dir)).toEqual(["4242.json"]);
    expect(loadSessions(dir)).toEqual([{ journalPath: journal, session }]);
    removeJournal(journal);
    expect(loadSessions(dir)).toEqual([]);
  });

  it("keeps a file's first backup when the file is rewritten again", () => {
    const first = withFile(base, { path: "/w/mcp.json", source: "cursor-mcp", backupPath: "/b/clean.json", writtenHash: "1" });
    const second = withFile(first, { path: "/w/mcp.json", source: "cursor-mcp", backupPath: undefined, writtenHash: "2" });
    expect(second.files).toEqual([{ path: "/w/mcp.json", source: "cursor-mcp", backupPath: "/b/clean.json", writtenHash: "2" }]);
  });

  it("skips journals it cannot read", () => {
    fs.writeFileSync(path.join(dir, "1.json"), "{ not json");
    fs.writeFileSync(path.join(dir, "2.json"), JSON.stringify({ ...base, version: 2 }));
    fs.writeFileSync(path.join(dir, "3.json"), JSON.stringify({ ...base, files: [{ path: "/x", source: "nope", writtenHash: "h" }] }));
    fs.writeFileSync(path.join(dir, "notes.txt"), "ignored");
    expect(loadSessions(dir)).toEqual([]);
    expect(loadSessions(path.join(dir, "missing"))).toEqual([]);
    expect(parseSession(JSON.stringify(base))).toEqual(base);
  });
});

describe("isProcessAlive", () => {
  it("is true for this process and false for one that has exited", () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    const exited = spawnSync(process.execPath, ["-e", "0"]);
    expect(exited.pid).toBeGreaterThan(0);
    expect(isProcessAlive(exited.pid as number)).toBe(false);
  });
});
