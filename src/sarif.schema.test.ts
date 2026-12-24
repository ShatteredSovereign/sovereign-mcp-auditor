/**
 * Conformance: every kind of log the serializer produces must validate against the
 * official OASIS SARIF 2.1.0 JSON schema, vendored in test/fixtures/ (from
 * https://github.com/oasis-tcs/sarif-spec, sarif-2.1/schema/sarif-schema-2.1.0.json).
 * The schema is draft-04, hence ajv-draft-04. Format checks (uri, date-time) are off:
 * ajv's format plugin would be one more dev dependency for checks this module's
 * own tests make (uris are percent-encoded ASCII).
 */
import * as fs from "fs";
import * as path from "path";
import Ajv from "ajv-draft-04";
import { describe, expect, it } from "vitest";
import type { ScanReport, ScannedConfig, ScannedServer } from "./scan";
import { toSarif } from "./sarif";
import type { StaticFinding } from "./staticAnalyzer";
import { COMBINATION_RULES, DANGER_PATTERNS } from "./staticRules";

const schema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "test", "fixtures", "sarif-schema-2.1.0.json"), "utf-8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
const validate = ajv.compile(schema);

const finding = (over: Partial<StaticFinding> = {}): StaticFinding => ({ severity: "critical", category: "shell-execution", description: "Runs other programs", file: "/repo/server.js", line: 3, snippet: "exec(x)", ...over });
const server = (findings: StaticFinding[], name = "fs"): ScannedServer => ({ name, nameFlags: [], transport: "stdio", target: "node", riskLevel: "critical", summary: "s", findings });
const config = (servers: ScannedServer[], filePath = "/repo/.mcp.json"): ScannedConfig => ({ harness: "Cursor", label: "Cursor", filePath, scope: "workspace", servers });
const report = (configs: ScannedConfig[], problems: ScanReport["problems"] = []): ScanReport => ({ searched: [], configs, problems, counts: { critical: 0, high: 0, medium: 0, clean: 0, "not-scanned": 0 } });
const options = { root: "/repo", toolVersion: "0.1.8", pathApi: path.posix };

function expectValid(r: ScanReport, label: string): boolean {
  const log = JSON.parse(JSON.stringify(toSarif(r, options)));
  const ok = Boolean(validate(log));
  expect(ok, `${label}: ${JSON.stringify(validate.errors?.slice(0, 3))}`).toBe(true);
  return ok;
}

describe("SARIF 2.1.0 schema conformance", () => {
  it("rejects a log that is not SARIF 2.1.0 (the validator is not vacuous)", () => {
    expect(validate({ version: "9.9", runs: [] })).toBe(false);
    expect(validate({ version: "2.1.0", runs: [{ tool: {} }] })).toBe(false);
  });

  it("accepts an empty report, a report with only unreadable files and a clean server", () => {
    expect(expectValid(report([]), "empty")).toBe(true);
    expectValid(report([], [{ filePath: "/repo/.mcp.json", reason: "not valid JSON" }, { filePath: "/home/me/x", reason: "denied" }]), "problems");
    expectValid(report([config([server([])])]), "clean");
  });

  it("accepts every severity, every category and each kind of location", () => {
    const categories = [...new Set([...DANGER_PATTERNS.map((p) => p.category), ...COMBINATION_RULES.map((c) => c.category)])];
    const findings = categories.flatMap((category) => (["critical", "high", "medium", "info"] as const).map((severity) => finding({ category, severity })));
    expect(expectValid(report([config([server(findings)])]), "all categories")).toBe(true);
    expectValid(report([config([server([finding({ file: "/elsewhere/x.js" }), (() => { const f = finding(); delete f.file; delete f.line; return f; })()])])]), "fallback to the config file");
    expectValid(report([config([server([finding({ file: "/elsewhere/x.js" })])], "/home/me/.claude.json")]), "logical location only");
  });

  it("accepts hostile text, odd characters and lone surrogates", () => {
    const hostile = "\u001b[2J\u202e [x](1) \ud800 \u{e0041}\u{1f600} \\ \"\n<script>";
    expect(expectValid(report([config([server([finding({ description: hostile, snippet: hostile, file: `/repo/${hostile}.js`, category: hostile })], hostile)])], [{ filePath: `/repo/${hostile}`, reason: hostile }]), "hostile")).toBe(true);
  });
});
