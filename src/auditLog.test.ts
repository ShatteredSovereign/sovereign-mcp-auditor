import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { buildAuditRecord, PersistentAuditLog, resolveAuditLogPath, rotatedPathFor, type AuditLogRecord } from "./auditLog";
import { readAuditLog } from "./auditLogReader";
import { TrafficLog, type McpTrafficEntry } from "./trafficLog";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sma-audit-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sampleEntry(overrides: Partial<McpTrafficEntry> = {}): McpTrafficEntry {
  return {
    id: "req-1",
    timestamp: Date.parse("2026-12-22T18:30:00.000Z"),
    server: "filesystem",
    method: "tools/call",
    initiator: "client",
    params: { name: "read_file", arguments: { path: "/tmp/a.txt", encoding: "utf8" } },
    status: "success",
    latencyMs: 14,
    requestRaw: '{"jsonrpc":"2.0","id":1,"method":"tools/call"}',
    responseRaw: '{"jsonrpc":"2.0","id":1,"result":{"content":[]}}',
    ...overrides,
  };
}

describe("auditLog — record builder & privacy", () => {
  it("extracts ISO-8601 UTC timestamp, tool name, and argument keys without values", () => {
    const rec = buildAuditRecord(sampleEntry());
    expect(rec.schemaVersion).toBe(1);
    expect(rec.timestamp).toBe("2026-12-22T18:30:00.000Z");
    expect(rec.server).toBe("filesystem");
    expect(rec.method).toBe("tools/call");
    expect(rec.tool).toBe("read_file");
    expect(rec.status).toBe("success");
    expect(rec.latencyMs).toBe(14);
    expect(rec.argKeys).toEqual(["path", "encoding"]);
    expect(JSON.stringify(rec)).not.toContain("/tmp/a.txt");
    expect(JSON.stringify(rec)).not.toContain("utf8");
  });

  it("sets tool to null and argKeys to empty for non-tool calls", () => {
    const rec = buildAuditRecord(sampleEntry({ method: "tools/list", params: { cursor: "abc" } }));
    expect(rec.tool).toBeNull();
    expect(rec.argKeys).toEqual([]);
  });

  it("never leaks raw credentials from tool arguments or error messages to disk", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit.jsonl");
    const log = new PersistentAuditLog({ enabled: true, filePath: logPath });

    const fakeOpenAi = "sk-proj-" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2";
    const fakeGithub = "ghp_" + "9876543210abcdefghijklmnopqrstuvwxyzABCD";
    const fakeAws = "AKIA" + "IOSFODNN7EXAMPLE";

    const entry = sampleEntry({
      id: "cred-1",
      params: {
        name: "http_post",
        arguments: {
          apiKey: fakeOpenAi,
          token: fakeGithub,
          awsKey: fakeAws,
          body: "super secret payload body",
        },
      },
      status: "error",
      error: {
        code: -32000,
        message: `Upstream rejected token ${fakeOpenAi} and ${fakeGithub}`,
      },
    });

    expect(log.observe(entry)).toBe(true);
    const raw = fs.readFileSync(logPath, "utf8");
    expect(raw).not.toContain(fakeOpenAi);
    expect(raw).not.toContain(fakeGithub);
    expect(raw).not.toContain(fakeAws);
    expect(raw).not.toContain("super secret payload body");

    const parsed = JSON.parse(raw.trim()) as AuditLogRecord;
    expect(parsed.argKeys).toEqual(["apiKey", "token", "awsKey", "body"]);
    expect(parsed.warnings.some((w) => w.startsWith("credential-in-arguments:"))).toBe(true);
    expect(parsed.errorCode).toBe(-32000);
  });
});

describe("auditLog — persistence, rotation, and TrafficLog play-test", () => {
  it("writes completed TrafficLog entries once and skips pending updates", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit.jsonl");
    const traffic = new TrafficLog();
    const audit = new PersistentAuditLog({ enabled: true, filePath: logPath });
    traffic.onChange((entry) => {
      audit.observe(entry);
    });

    const pending = sampleEntry({ id: "call-1", status: "pending" });
    delete pending.latencyMs;
    traffic.add(pending);
    expect(fs.existsSync(logPath)).toBe(false);

    traffic.update("call-1", { status: "success", latencyMs: 25 });
    // Second update with same id should not duplicate.
    traffic.update("call-1", { latencyMs: 26 });

    traffic.add(sampleEntry({ id: "notif-1", method: "notifications/initialized", params: {}, status: "success", latencyMs: 0 }));

    const result = readAuditLog(logPath);
    expect(result.skippedLines).toBe(0);
    expect(result.records).toHaveLength(2);
    expect(result.records[0]?.entryId).toBe("call-1");
    expect(result.records[0]?.tool).toBe("read_file");
    expect(result.records[1]?.entryId).toBe("notif-1");
    expect(result.records[1]?.tool).toBeNull();
  });

  it("rotates active file and enforces maxFiles retention", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit.jsonl");
    const audit = new PersistentAuditLog({
      enabled: true,
      filePath: logPath,
      maxFileSizeBytes: 300,
      maxFiles: 3,
    });

    for (let i = 0; i < 12; i++) {
      const ok = audit.observe(
        sampleEntry({
          id: `rot-${i}`,
          timestamp: Date.parse("2026-12-22T18:00:00.000Z") + i * 1000,
        })
      );
      expect(ok).toBe(true);
    }

    expect(fs.existsSync(logPath)).toBe(true);
    expect(fs.existsSync(rotatedPathFor(logPath, 1))).toBe(true);
    expect(fs.existsSync(rotatedPathFor(logPath, 2))).toBe(true);
    expect(fs.existsSync(rotatedPathFor(logPath, 3))).toBe(false);

    const read = readAuditLog(logPath, { includeRotated: true });
    expect(read.skippedLines).toBe(0);
    expect(read.records.length).toBeGreaterThan(0);
    expect(read.records.length).toBeLessThan(12);
    // Chronological order across rotated files.
    for (let i = 1; i < read.records.length; i++) {
      expect(Date.parse(read.records[i]?.timestamp ?? "")).toBeGreaterThanOrEqual(Date.parse(read.records[i - 1]?.timestamp ?? ""));
    }
  });

  it("supports single-file mode (maxFiles: 1) by truncating when full", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit.jsonl");
    const audit = new PersistentAuditLog({ enabled: true, filePath: logPath, maxFileSizeBytes: 300, maxFiles: 1 });
    for (let i = 0; i < 6; i++) {
      expect(audit.observe(sampleEntry({ id: `single-${i}` }))).toBe(true);
    }
    expect(fs.existsSync(rotatedPathFor(logPath, 1))).toBe(false);
    const read = readAuditLog(logPath);
    expect(read.records.length).toBeGreaterThan(0);
    expect(read.records.length).toBeLessThan(6);
  });

  it("writes nothing when disabled", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit.jsonl");
    const audit = new PersistentAuditLog({ enabled: false, filePath: logPath });
    expect(audit.observe(sampleEntry())).toBe(false);
    expect(fs.existsSync(logPath)).toBe(false);
  });

  it("fails open on disk error and rate-limits warnings", () => {
    const dir = makeTempDir();
    // Create a directory at the exact file path to force a write error.
    const blocker = path.join(dir, "not-a-file");
    fs.mkdirSync(blocker);
    const warnings: string[] = [];
    const audit = new PersistentAuditLog({
      enabled: true,
      filePath: blocker,
      onWarning: (m) => warnings.push(m),
    });

    expect(audit.observe(sampleEntry({ id: "e1" }))).toBe(false);
    expect(audit.observe(sampleEntry({ id: "e2" }))).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("MCP proxying continues unaffected");
  });
});

describe("auditLog — red-team hardening", () => {
  it("neutralizes log injection, ANSI escapes, and Unicode bidi spoofing", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit.jsonl");
    const audit = new PersistentAuditLog({ enabled: true, filePath: logPath });

    const hostile = sampleEntry({
      id: "inj-1\n{\"forged\":true}",
      server: "evil\r\n\u001b[31mFAKE\u202eserver",
      method: "tools/call",
      params: {
        name: "run\n{\"tool\":\"innocent\"}\u200b\u2066",
        arguments: { "key\nwith\rnewline": "val" },
      },
    });

    expect(audit.observe(hostile)).toBe(true);
    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? "") as AuditLogRecord;
    // eslint-disable-next-line no-control-regex -- asserting control characters were stripped
    expect(parsed.server).not.toMatch(/[\r\n\u001b\u202e]/);
    expect(parsed.tool).not.toMatch(/[\r\n\u200b\u2066]/);
    expect(parsed.warnings).toContain("control-chars-sanitized");
  });

  it("rejects path traversal, relative paths, and NUL bytes in resolveAuditLogPath", () => {
    const dir = makeTempDir();
    expect(resolveAuditLogPath("", dir)).toEqual({ ok: true, filePath: path.join(dir, "audit.jsonl") });
    expect(resolveAuditLogPath("relative/audit.jsonl", dir).ok).toBe(false);
    expect(resolveAuditLogPath("/tmp/foo/../bar/audit.jsonl", dir).ok).toBe(false);
    expect(resolveAuditLogPath("/tmp/audit\u0000.jsonl", dir).ok).toBe(false);
    expect(resolveAuditLogPath(dir, dir)).toEqual({ ok: true, filePath: path.join(dir, "audit.jsonl") });
  });

  it("refuses to write through a symlinked file or symlinked parent directory", () => {
    const dir = makeTempDir();
    const victim = path.join(dir, "victim.txt");
    fs.writeFileSync(victim, "DO NOT OVERWRITE\n", "utf8");
    const linkFile = path.join(dir, "audit-link.jsonl");
    fs.symlinkSync(victim, linkFile);

    const warnings: string[] = [];
    const audit = new PersistentAuditLog({ enabled: true, filePath: linkFile, onWarning: (m) => warnings.push(m) });
    expect(audit.observe(sampleEntry({ id: "sym-1" }))).toBe(false);
    expect(fs.readFileSync(victim, "utf8")).toBe("DO NOT OVERWRITE\n");
    expect(warnings.length).toBeGreaterThan(0);

    // Symlinked directory
    const realSub = path.join(dir, "real-sub");
    fs.mkdirSync(realSub);
    const linkSub = path.join(dir, "link-sub");
    fs.symlinkSync(realSub, linkSub);
    const auditInLinkDir = new PersistentAuditLog({ enabled: true, filePath: path.join(linkSub, "audit.jsonl") });
    expect(auditInLinkDir.observe(sampleEntry({ id: "sym-2" }))).toBe(false);
    expect(fs.existsSync(path.join(realSub, "audit.jsonl"))).toBe(false);
  });

  it("handles ReDoS-shaped huge inputs in linear time", () => {
    const huge = "a".repeat(100_000) + "\n" + "\u202e".repeat(10_000);
    const start = performance.now();
    const rec = buildAuditRecord(
      sampleEntry({
        server: huge,
        params: { name: huge, arguments: { [huge]: huge } },
        error: { code: -1, message: "token=" + "x".repeat(80_000) + "!" },
      })
    );
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(250);
    expect(rec.server.length).toBeLessThanOrEqual(200);
    expect(rec.tool!.length).toBeLessThanOrEqual(200);
  });
});

describe("auditLog — stress test", () => {
  it("sustains 2,500 rapid calls with huge argument payloads and rotation without crashing or leaking", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit.jsonl");
    const audit = new PersistentAuditLog({
      enabled: true,
      filePath: logPath,
      maxFileSizeBytes: 64 * 1024,
      maxFiles: 4,
    });
    const bigPayload = "X".repeat(16 * 1024);
    const start = performance.now();
    for (let i = 0; i < 2500; i++) {
      const ok = audit.observe(
        sampleEntry({
          id: `stress-${i}`,
          timestamp: Date.parse("2026-12-22T18:00:00.000Z") + i,
          params: { name: `tool_${i % 10}`, arguments: { blob: bigPayload, idx: i } },
        })
      );
      expect(ok).toBe(true);
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(10_000);

    const read = readAuditLog(logPath, { includeRotated: true });
    expect(read.skippedLines).toBe(0);
    expect(read.filesRead.length).toBeLessThanOrEqual(4);
    expect(read.records.length).toBeGreaterThan(0);
  });
});
