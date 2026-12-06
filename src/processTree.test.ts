import { spawn, type ChildProcess } from "child_process";
import { afterEach, describe, expect, it } from "vitest";
import { descendantsOf, listProcesses, parsePidPairs, parseProcStat } from "./processTree";

describe("process table parsing", () => {
  it("reads ps / PowerShell pid-ppid pairs and ignores other lines", () => {
    expect(parsePidPairs("  1     0\n 42  1\r\nPID PPID\n\n 7 42 ")).toEqual([
      { pid: 1, ppid: 0 },
      { pid: 42, ppid: 1 },
      { pid: 7, ppid: 42 },
    ]);
  });

  it("reads /proc/<pid>/stat even when the command name has spaces and parentheses", () => {
    expect(parseProcStat("1234 (my (weird) name) S 99 1234 1234 0 -1 4194560")).toEqual({ pid: 1234, ppid: 99 });
    expect(parseProcStat("garbage")).toBeNull();
  });
});

describe("descendantsOf", () => {
  it("maps children and grandchildren to their root, and stops at self-parented rows", () => {
    const table = [
      { pid: 0, ppid: 0 },
      { pid: 10, ppid: 1 },
      { pid: 11, ppid: 10 },
      { pid: 12, ppid: 11 },
      { pid: 20, ppid: 1 },
      { pid: 21, ppid: 20 },
    ];
    expect([...descendantsOf([10], table)]).toEqual([[10, 10], [11, 10], [12, 10]]);
    expect(descendantsOf([10, 20], table).get(21)).toBe(20);
    expect(descendantsOf([0], table).size).toBe(1);
  });
});

describe("listProcesses on this machine", () => {
  const started: ChildProcess[] = [];
  afterEach(() => {
    for (const child of started) child.kill();
  });

  it("finds a grandchild of a process this test starts", async () => {
    // The parent starts a child and prints its pid, like npx starting node.
    const parent = spawn(
      process.execPath,
      ["-e", "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); process.on('SIGTERM', () => { c.kill(); process.exit(); }); setInterval(() => {}, 1000);"],
      { stdio: ["ignore", "pipe", "inherit"] }
    );
    started.push(parent);
    const childPid = await new Promise<number>((resolve) => parent.stdout?.once("data", (d: Buffer) => resolve(Number(String(d).trim()))));
    try {
      const owners = descendantsOf([parent.pid as number], await listProcesses());
      expect(owners.get(childPid)).toBe(parent.pid);
    } finally {
      process.kill(childPid);
    }
  }, 20000);
});
