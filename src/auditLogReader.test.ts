import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AUDIT_SCHEMA_VERSION, type AuditLogRecord } from "./auditLog";
import { filterAuditRecords, formatAuditTimeline, parseAuditJsonl, readAuditLog } from "./auditLogReader";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sma-reader-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function rec(overrides: Partial<AuditLogRecord> = {}): AuditLogRecord {
  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    timestamp: "2026-12-22T18:00:00.000Z",
    entryId: "e-1",
    server: "github",
    method: "tools/call",
    tool: "create_issue",
    initiator: "client",
    status: "success",
    latencyMs: 42,
    argKeys: ["repo", "title"],
    warnings: [],
    ...overrides,
  };
}

describe("auditLogReader", () => {
  it("parses valid JSONL and skips corrupted or partial lines cleanly", () => {
    const content = [
      JSON.stringify(rec({ entryId: "ok-1" })),
      "",
      "{truncated json line",
      "[1, 2, 3]",
      JSON.stringify({ timestamp: "not-a-date", server: "s", method: "m" }),
      JSON.stringify(rec({ entryId: "ok-2", tool: "list_prs" })),
    ].join("\n");

    const parsed = parseAuditJsonl(content);
    expect(parsed.records).toHaveLength(2);
    expect(parsed.skippedLines).toBe(3);
    expect(parsed.records[1]?.tool).toBe("list_prs");
  });

  it("reads rotated files and active file in chronological order", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "audit.2.jsonl"), JSON.stringify(rec({ timestamp: "2026-12-22T10:00:00.000Z", entryId: "oldest" })) + "\n");
    fs.writeFileSync(path.join(dir, "audit.1.jsonl"), JSON.stringify(rec({ timestamp: "2026-12-22T11:00:00.000Z", entryId: "middle" })) + "\n");
    fs.writeFileSync(path.join(dir, "audit.jsonl"), JSON.stringify(rec({ timestamp: "2026-12-22T12:00:00.000Z", entryId: "newest" })) + "\n");

    const res = readAuditLog(dir);
    expect(res.filesRead).toHaveLength(3);
    expect(res.records.map((r) => r.entryId)).toEqual(["oldest", "middle", "newest"]);
  });

  it("filters by server, tool, method, status, since/until, warningsOnly, and limit", () => {
    const items: AuditLogRecord[] = [
      rec({ entryId: "1", timestamp: "2026-12-22T10:00:00.000Z", server: "fs", tool: "read_file", status: "success" }),
      rec({ entryId: "2", timestamp: "2026-12-22T11:00:00.000Z", server: "github", tool: "create_issue", status: "error", warnings: ["credential-in-arguments:github-pat"] }),
      rec({ entryId: "3", timestamp: "2026-12-22T12:00:00.000Z", server: "github", tool: "create_issue", status: "success" }),
    ];

    expect(filterAuditRecords(items, { server: "GITHUB" }).map((r) => r.entryId)).toEqual(["2", "3"]);
    expect(filterAuditRecords(items, { tool: "read_file" }).map((r) => r.entryId)).toEqual(["1"]);
    expect(filterAuditRecords(items, { status: "error" }).map((r) => r.entryId)).toEqual(["2"]);
    expect(filterAuditRecords(items, { warningsOnly: true }).map((r) => r.entryId)).toEqual(["2"]);
    expect(filterAuditRecords(items, { sinceMs: Date.parse("2026-12-22T10:30:00.000Z"), untilMs: Date.parse("2026-12-22T11:30:00.000Z") }).map((r) => r.entryId)).toEqual(["2"]);
    expect(filterAuditRecords(items, { limit: 1 }).map((r) => r.entryId)).toEqual(["3"]);
  });

  it("formats table, json, jsonl, and formula-safe CSV", () => {
    const records = [
      rec({ server: "=CMD|' /C calc'!A0", tool: "+evil_tool", warnings: ["@SUM(1,1)"] }),
    ];

    const csv = formatAuditTimeline(records, "csv");
    const lines = csv.split("\n");
    expect(lines[0]).toContain("timestamp,server,method,tool");
    expect(lines[1]).toContain("'=CMD|' /C calc'!A0");
    expect(lines[1]).toContain("'+evil_tool");
    expect(lines[1]).toContain("'@SUM(1,1)");

    const json = JSON.parse(formatAuditTimeline(records, "json", 2)) as { count: number; skippedLines: number; records: AuditLogRecord[] };
    expect(json.count).toBe(1);
    expect(json.skippedLines).toBe(2);

    const jsonl = formatAuditTimeline(records, "jsonl");
    expect(JSON.parse(jsonl).server).toBe("=CMD|' /C calc'!A0");

    const table = formatAuditTimeline(records, "table", 1);
    expect(table).toContain("TIME (UTC)");
    expect(table).toContain("1 malformed/partial JSONL line(s) skipped");
  });

  it("refuses symlinked audit log paths and oversized log files (FM-009 / FM-011)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-audit-hardening-"));
    try {
      const realLog = path.join(dir, "real.jsonl");
      fs.writeFileSync(realLog, '{"timestamp":"2026-12-25T00:00:00Z","server":"s","method":"tools/call"}\n');
      const linkLog = path.join(dir, "link.jsonl");
      fs.symlinkSync(realLog, linkLog);

      expect(() => readAuditLog(linkLog)).toThrow(/symlink/i);
      expect(() => readAuditLog(realLog, { maxBytes: 16 })).toThrow(/exceeds 16 byte limit/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
