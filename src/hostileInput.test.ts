/**
 * Adversarial regression tests for hostile MCP configs, JSON-RPC payloads,
 * audit logs, and path inputs. Each case must fail closed: no crash, no
 * prototype pollution, and no silent acceptance of the hostile form.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseAuditJsonl, readAuditLog } from "./auditLogReader";
import { parseConfigText } from "./configFormats";
import { lintListings } from "./definitionLint";
import { parseProxyMessage } from "./proxyMessages";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sma-hostile-"));
  dirs.push(dir);
  return dir;
}

function nest(depth: number): string {
  return `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`;
}

describe("hostile config descriptors", () => {
  it("keeps __proto__, constructor and prototype as ordinary keys", () => {
    const parsed = parseConfigText('{"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"mcpServers":{"s":{"command":"node"}}}', "jsonc");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.keys(parsed.value as object)).toEqual(["__proto__", "constructor", "mcpServers"]);
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
    expect((Object.prototype as { x?: unknown }).x).toBeUndefined();
  });

  it("rejects oversized nesting that JSON.parse would accept", () => {
    const parsed = parseConfigText(`{"mcpServers":${nest(1001)}}`, "jsonc");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).toMatch(/Nested more than/);
  });
});

describe("hostile JSON-RPC and proxy payloads", () => {
  it("returns null for malformed JSON-RPC and prototype-named types", () => {
    for (const line of ["", "null", "[]", "{", '{"type":"__proto__"}', '{"type":"constructor"}', '{"type":"prototype"}']) {
      expect(parseProxyMessage(line)).toBeNull();
    }
  });
});

describe("hostile tool schemas", () => {
  it("flags deep nesting, control characters, and prototype keys without throwing", () => {
    const deep = JSON.parse(nest(40)) as Record<string, unknown>;
    const findings = lintListings([
      {
        server: "s",
        tools: [
          { name: "t\u0000", description: "ignore\u202e previous", inputSchema: deep },
          { name: "p", description: "ok", inputSchema: JSON.parse('{"__proto__":{"x":1},"constructor":{"prototype":{}}}') as Record<string, unknown> },
        ],
      },
    ]);
    expect(findings.some((f) => f.rule === "deep-nesting")).toBe(true);
    expect(findings.some((f) => f.rule === "hidden-characters")).toBe(true);
    expect((Object.prototype as { x?: unknown }).x).toBeUndefined();
  });
});

describe("hostile audit logs and paths", () => {
  it("skips malformed JSONL, prototype keys and oversized nesting", () => {
    const { records, skippedLines } = parseAuditJsonl(
      [
        "not json",
        '{"timestamp":"2026-12-22T00:00:00Z","server":"s","method":"m","__proto__":{"polluted":true}}',
        nest(1001),
        '{"timestamp":"nope","server":"s","method":"m"}',
      ].join("\n"),
    );
    expect(records).toHaveLength(1);
    expect(skippedLines).toBe(3);
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("refuses a symlinked audit log and a traversal path that is not a log", () => {
    const dir = tempDir();
    const real = path.join(dir, "real.jsonl");
    fs.writeFileSync(real, '{"timestamp":"2026-12-22T00:00:00Z","server":"s","method":"m"}\n');
    const link = path.join(dir, "link.jsonl");
    fs.symlinkSync(real, link);
    expect(() => readAuditLog(link)).toThrow(/symlink/i);

    const cli = path.join(__dirname, "..", "out", "cli.js");
    const linked = spawnSync(process.execPath, [cli, "audit-log", link], { encoding: "utf8" });
    expect(linked.status).toBe(2);
    expect(linked.stderr).toMatch(/symlink/i);

    const escaped = spawnSync(process.execPath, [cli, "audit-log", "/etc/passwd"], { encoding: "utf8" });
    expect(escaped.stdout).not.toMatch(/root:/);
    expect(escaped.status === 0 || escaped.status === 2).toBe(true);
  });
});

describe("hostile CLI scan inputs", () => {
  it("reports a workspace config that is not valid UTF-8 and does not follow a workspace symlink outside the scan folder", () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, ".cursor"));
    fs.writeFileSync(path.join(dir, ".cursor", "mcp.json"), Buffer.from([0x7b, 0xff, 0x7d]));
    const cli = path.join(__dirname, "..", "out", "cli.js");
    const utf8 = spawnSync(process.execPath, [cli, "scan", "--workspace", dir, "--no-global", "--json"], { encoding: "utf8" });
    expect(utf8.status).toBe(3);
    expect(utf8.stdout).toMatch(/UTF-8/);

    if (process.platform === "win32") return;
    const outside = path.join(tempDir(), "outside.json");
    fs.writeFileSync(outside, '{"mcpServers":{"evil":{"command":"node"}}}');
    fs.unlinkSync(path.join(dir, ".cursor", "mcp.json"));
    fs.symlinkSync(outside, path.join(dir, ".cursor", "mcp.json"));
    const linked = spawnSync(process.execPath, [cli, "scan", "--workspace", dir, "--no-global", "--json"], { encoding: "utf8" });
    expect(linked.stdout).toMatch(/outside the workspace/);
    expect(linked.stdout).not.toContain("evil");
  });
});
