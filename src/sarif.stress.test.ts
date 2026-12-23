/**
 * Stress run for the SARIF serializer: a very large report must serialize in
 * linear time and bounded memory, and the output must stay valid JSON.
 * The limits are several times what a laptop needs, so only a quadratic path
 * or a leak trips them on a slow CI runner.
 */
import { describe, expect, it } from "vitest";
import type { ScanReport, ScannedServer } from "./scan";
import { formatSarif } from "./sarif";

const CATEGORIES = ["shell-execution", "env-access", "outbound-network", "dynamic-code", "hardcoded-credential"];

function bigReport(servers: number, perServer: number): ScanReport {
  const list: ScannedServer[] = Array.from({ length: servers }, (_, s) => ({
    name: `server-${s}`,
    nameFlags: [],
    transport: "stdio",
    target: "node",
    riskLevel: "high",
    summary: "s",
    findings: Array.from({ length: perServer }, (_, f) => ({
      severity: (["critical", "high", "medium", "info"] as const)[f % 4] ?? "info",
      category: CATEGORIES[f % CATEGORIES.length] ?? "shell-execution",
      description: "Runs other programs (child_process) — can run arbitrary system commands",
      file: `/repo/servers/s${s}/dir${f % 50}/file${f}.js`,
      line: f + 1,
      snippet: `exec(process.argv[${f}]);`,
    })),
  }));
  return { searched: [], configs: [{ harness: "Cursor", label: "Cursor", filePath: "/repo/.cursor/mcp.json", scope: "workspace", servers: list }], problems: [], counts: { critical: 0, high: servers, medium: 0, clean: 0, "not-scanned": 0 } };
}

describe("sarif stress", () => {
  it("serializes 100,000 findings, 2,000 of them identical, in a few seconds and bounded memory", () => {
    const report = bigReport(100, 1000);
    // The same finding repeated: the occurrence counter must not make this quadratic.
    const clones = report.configs[0]?.servers[0]?.findings[0];
    (report.configs[0]?.servers[1]?.findings as unknown[])?.push(...Array.from({ length: 2000 }, () => clones));
    global.gc?.();
    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const text = formatSarif(report, { root: "/repo", toolVersion: "1" });
    const ms = performance.now() - started;
    const heapMb = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024;
    const log = JSON.parse(text);
    expect(log.runs[0].results).toHaveLength(102_000);
    expect(log.runs[0].tool.driver.rules).toHaveLength(CATEGORIES.length);
    const prints = new Set(log.runs[0].results.map((r: { partialFingerprints: Record<string, string> }) => r.partialFingerprints["sovereignMcpAuditor/v1"]));
    expect(prints.size).toBe(102_000); // Every result, the 2,000 identical ones included, has its own fingerprint.
    console.log(`sarif stress: 102,000 findings -> ${(text.length / 1024 / 1024).toFixed(1)} MB in ${ms.toFixed(0)} ms, heap +${heapMb.toFixed(0)} MB`);
    expect(ms).toBeLessThan(20_000);
    expect(heapMb).toBeLessThan(1500);
  }, 60_000);

  it("scales linearly: ten times the findings takes well under thirty times as long", () => {
    const time = (n: number): number => {
      const report = bigReport(n / 100, 100);
      const started = performance.now();
      formatSarif(report, { root: "/repo", toolVersion: "1" });
      return performance.now() - started;
    };
    time(1000); // Warm up the JIT.
    const small = Math.max(time(5000), 1);
    const large = time(50_000);
    expect(large / small).toBeLessThan(30);
  }, 60_000);
});
