import { describe, expect, it } from "vitest";
import type { ScanReport } from "./scan";
import { EXIT_FINDINGS, EXIT_OK, EXIT_UNREADABLE, exitCodeFor, formatJson, formatText } from "./scanReport";

const report = (over: Partial<ScanReport> = {}): ScanReport => ({
  searched: [],
  configs: [],
  problems: [],
  counts: { critical: 0, high: 0, medium: 0, clean: 0, "not-scanned": 0 },
  ...over,
});

describe("exitCodeFor", () => {
  it("puts a critical or high finding ahead of unreadable files, and medium findings do not fail", () => {
    const problems = [{ filePath: "/x", reason: "bad" }];
    expect(exitCodeFor(report())).toBe(EXIT_OK);
    expect(exitCodeFor(report({ counts: { critical: 0, high: 0, medium: 3, clean: 0, "not-scanned": 0 } }))).toBe(EXIT_OK);
    expect(exitCodeFor(report({ problems }))).toBe(EXIT_UNREADABLE);
    expect(exitCodeFor(report({ problems, counts: { critical: 0, high: 1, medium: 0, clean: 0, "not-scanned": 0 } }))).toBe(EXIT_FINDINGS);
  });
});

describe("exitCodeFor with --fail-on", () => {
  const counts = (over: Partial<ScanReport["counts"]>): ScanReport["counts"] => ({ critical: 0, high: 0, medium: 0, clean: 0, "not-scanned": 0, ...over });

  it("fails at the chosen level or worse and not below it", () => {
    const high = report({ counts: counts({ high: 1 }) });
    const medium = report({ counts: counts({ medium: 1 }) });
    expect(exitCodeFor(high, "critical")).toBe(EXIT_OK);
    expect(exitCodeFor(high, "high")).toBe(EXIT_FINDINGS);
    expect(exitCodeFor(medium, "high")).toBe(EXIT_OK);
    expect(exitCodeFor(medium, "medium")).toBe(EXIT_FINDINGS);
    expect(exitCodeFor(report({ counts: counts({ critical: 2 }) }), "medium")).toBe(EXIT_FINDINGS);
  });

  it("never fails on findings with none, but still reports unreadable files", () => {
    const problems = [{ filePath: "/x", reason: "bad" }];
    expect(exitCodeFor(report({ counts: counts({ critical: 5 }) }), "none")).toBe(EXIT_OK);
    expect(exitCodeFor(report({ problems, counts: counts({ critical: 5 }) }), "none")).toBe(EXIT_UNREADABLE);
  });

  it("puts the exit code for the chosen level in the JSON", () => {
    const r = report({ counts: counts({ medium: 1 }) });
    expect(JSON.parse(formatJson(r)).exitCode).toBe(EXIT_OK);
    expect(JSON.parse(formatJson(r, "medium")).exitCode).toBe(EXIT_FINDINGS);
  });
});

describe("formatting", () => {
  it("shows a problem's hidden characters as markers in text, and includes the exit code in JSON", () => {
    const r = report({ problems: [{ filePath: "/x\u001b[31m", reason: "not valid JSON" }] });
    expect(formatText(r)).toContain("/x⟦ESC⟧[31m: not valid JSON");
    expect(JSON.parse(formatJson(r))).toMatchObject({ tool: "sovereign-mcp-auditor", exitCode: EXIT_UNREADABLE });
  });

  it("caps findings per server in text and points to --json", () => {
    const findings = Array.from({ length: 7 }, (_, i) => ({ severity: "medium" as const, category: "env-access", description: "d", file: "/s.js", line: i + 1 }));
    const r = report({ configs: [{ harness: "Cursor", label: "l", filePath: "/c", scope: "workspace", servers: [{ name: "s", nameFlags: [], transport: "stdio", target: "node", riskLevel: "medium", summary: "x", findings }] }] });
    const text = formatText(r);
    expect(text.match(/- medium env-access/g)).toHaveLength(5);
    expect(text).toContain("...and 2 more (use --json for all)");
  });
});
