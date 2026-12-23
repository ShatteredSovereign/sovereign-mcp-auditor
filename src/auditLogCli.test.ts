import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AUDIT_SCHEMA_VERSION, type AuditLogRecord } from "./auditLog";
import { main } from "./cli";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sma-cli-audit-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function runCli(argv: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  return main(argv, { stdout: (t) => out.push(t), stderr: (t) => err.push(t), cwd }).then((code) => ({
    code,
    stdout: out.join("\n"),
    stderr: err.join("\n"),
  }));
}

function writeSampleLog(dir: string): string {
  const file = path.join(dir, "audit.jsonl");
  const rows: AuditLogRecord[] = [
    {
      schemaVersion: AUDIT_SCHEMA_VERSION,
      timestamp: "2026-12-22T15:00:00.000Z",
      entryId: "a1",
      server: "postgres",
      method: "tools/call",
      tool: "query",
      initiator: "client",
      status: "success",
      latencyMs: 12,
      argKeys: ["sql"],
      warnings: [],
    },
    {
      schemaVersion: AUDIT_SCHEMA_VERSION,
      timestamp: "2026-12-22T16:00:00.000Z",
      entryId: "a2",
      server: "slack",
      method: "tools/call",
      tool: "post_message",
      initiator: "client",
      status: "error",
      latencyMs: 85,
      argKeys: ["channel", "text"],
      errorCode: -32001,
      errorMessage: "rate limited",
      warnings: ["credential-in-arguments:slack-token"],
    },
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  return file;
}

describe("CLI audit-log subcommand", () => {
  it("prints help and exits 0", async () => {
    const res = await runCli(["audit-log", "--help"], process.cwd());
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("sovereign-mcp-auditor audit-log");
  });

  it("filters by --server, --tool, --since, --until and formats as json/table/csv", async () => {
    const dir = makeTempDir();
    const file = writeSampleLog(dir);
    const beforeContent = fs.readFileSync(file, "utf8");

    const jsonRes = await runCli(
      ["audit-log", file, "--server", "slack", "--tool", "post_message", "--since", "2026-12-22T15:30:00Z", "--format", "json"],
      dir
    );
    expect(jsonRes.code).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as { count: number; records: AuditLogRecord[] };
    expect(parsed.count).toBe(1);
    expect(parsed.records[0]?.tool).toBe("post_message");

    const csvRes = await runCli(["audit-log", file, "--format", "csv"], dir);
    expect(csvRes.code).toBe(0);
    expect(csvRes.stdout).toContain("postgres,tools/call,query");

    const tableRes = await runCli(["audit-log", file, "--warnings-only"], dir);
    expect(tableRes.code).toBe(0);
    expect(tableRes.stdout).toContain("post_message");
    expect(tableRes.stdout).not.toContain("postgres");

    // Read-only guarantee.
    expect(fs.readFileSync(file, "utf8")).toBe(beforeContent);
  });

  it("returns exit code 2 on missing path or invalid flags", async () => {
    const dir = makeTempDir();
    expect((await runCli(["audit-log"], dir)).code).toBe(2);
    expect((await runCli(["audit-log", path.join(dir, "nope.jsonl")], dir)).code).toBe(2);
    const file = writeSampleLog(dir);
    expect((await runCli(["audit-log", file, "--since", "not-a-date"], dir)).code).toBe(2);
    expect((await runCli(["audit-log", file, "--format", "xml"], dir)).code).toBe(2);
    expect((await runCli(["audit-log", file, "--limit", "-5"], dir)).code).toBe(2);
  });
});
