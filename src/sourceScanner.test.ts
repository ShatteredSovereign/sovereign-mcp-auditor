import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInThreadScanner, createSourceScanner } from "./sourceScanner";
import { COMPILED_SCAN_WORKER, makeTempDir, removeDir } from "./testSupport";

let dir: string;
beforeEach(() => {
  dir = makeTempDir("source-scanner");
});
afterEach(() => removeDir(dir));

/** A stand-in worker: hangs on "hang", exits on "crash", throws on "throw", answers clean otherwise. */
function fakeWorker(): string {
  const file = path.join(dir, "fakeWorker.js");
  fs.writeFileSync(
    file,
    `const { parentPort } = require("worker_threads");
parentPort.on("message", ({ id, serverName, sourcePath }) => {
  if (sourcePath === "hang") for (;;);
  if (sourcePath === "crash") process.exit(3);
  if (sourcePath === "oom") { const keep = []; for (;;) keep.push(new Array(1e5).fill(Math.random())); }
  if (sourcePath === "throw") return parentPort.postMessage({ id, error: "boom" });
  parentPort.postMessage({ id, result: { serverName, sourcePath, scanned: true, findings: [], summary: "ok", riskLevel: "clean" } });
});
`
  );
  return file;
}

describe("createSourceScanner", () => {
  it("scans in the compiled worker and returns the analyzer's result", async () => {
    fs.writeFileSync(path.join(dir, "server.js"), 'const { exec } = require("child_process");\nexec(cmd);\n');
    const scanner = createSourceScanner({ workerFile: COMPILED_SCAN_WORKER });
    try {
      const result = await scanner.scan("s", path.join(dir, "server.js"));
      expect(result).toMatchObject({ serverName: "s", scanned: true, riskLevel: "critical" });
    } finally {
      await scanner.close();
    }
  });

  it("stops a scan at its deadline, says why, and starts a fresh worker for the next one", async () => {
    const scanner = createSourceScanner({ workerFile: fakeWorker(), timeoutMs: 300 });
    try {
      const started = performance.now();
      const stuck = await scanner.scan("a", "hang");
      expect(performance.now() - started).toBeLessThan(3_000);
      expect(stuck).toMatchObject({ riskLevel: "not-scanned", reason: "the scan took longer than 0.3 s and was stopped" });
      expect(await scanner.scan("b", "fine")).toMatchObject({ serverName: "b", riskLevel: "clean" });
    } finally {
      await scanner.close();
    }
  });

  it("reports a worker that dies or a scan that throws, and keeps going", async () => {
    const scanner = createSourceScanner({ workerFile: fakeWorker() });
    try {
      expect(await scanner.scan("a", "crash")).toMatchObject({ riskLevel: "not-scanned", reason: "the scanner stopped before it finished" });
      expect(await scanner.scan("b", "throw")).toMatchObject({ riskLevel: "not-scanned", reason: "the scan failed: boom" });
      expect(await scanner.scan("c", "fine")).toMatchObject({ riskLevel: "clean" });
    } finally {
      await scanner.close();
    }
  });

  it("stops a worker that runs out of its heap limit instead of growing the host", async () => {
    const scanner = createSourceScanner({ workerFile: fakeWorker(), maxHeapMb: 32 });
    try {
      expect((await scanner.scan("a", "oom")).reason).toMatch(/^the scan failed: .*memory/i);
      expect(await scanner.scan("b", "fine")).toMatchObject({ riskLevel: "clean" });
    } finally {
      await scanner.close();
    }
  });

  it("answers scans in the order they were asked, each with its own result", async () => {
    const scanner = createSourceScanner({ workerFile: fakeWorker() });
    try {
      const results = await Promise.all(["a", "b", "c", "d"].map((name) => scanner.scan(name, name)));
      expect(results.map((r) => r.serverName)).toEqual(["a", "b", "c", "d"]);
    } finally {
      await scanner.close();
    }
  });

  it("does not scan when the worker file is missing, or after close", async () => {
    const missing = createSourceScanner({ workerFile: path.join(dir, "nope.js") });
    expect((await missing.scan("s", "x")).reason).toBe("the scanner is missing (nope.js)");
    await missing.close();

    const scanner = createSourceScanner({ workerFile: fakeWorker() });
    const pending = scanner.scan("s", "fine");
    await scanner.close();
    expect((await pending).riskLevel).toBe("clean");
    expect((await scanner.scan("t", "fine")).reason).toBe("the scanner was closed");
  });
});

describe("createInThreadScanner", () => {
  it("scans on the calling thread", async () => {
    fs.writeFileSync(path.join(dir, "s.py"), "eval(x)\n");
    const scanner = createInThreadScanner();
    expect((await scanner.scan("s", path.join(dir, "s.py"))).riskLevel).toBe("critical");
    await scanner.close();
  });
});
