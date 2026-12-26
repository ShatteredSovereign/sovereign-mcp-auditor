#!/usr/bin/env node
/**
 * CLI smoke check, run in CI on every OS after `npm run compile`: the built
 * `out/cli.js` starts under plain Node (no VS Code), scans the fixture
 * workspace read-only, prints valid JSON and returns the documented exit codes.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const fixture = join("test", "fixtures", "cli-workspace");
const run = (...args) => spawnSync(process.execPath, [join("out", "cli.js"), ...args], { encoding: "utf-8" });
const hashes = () =>
  readdirSync(fixture, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => `${e.name}:${createHash("sha256").update(readFileSync(join(e.parentPath, e.name))).digest("hex")}`)
    .sort()
    .join("\n");

const failures = [];
const expect = (ok, message) => ok || failures.push(message);

const before = hashes();
const scan = run("scan", "--workspace", fixture, "--no-global", "--json");
expect(scan.status === 1, `scan exit code ${scan.status}, expected 1 (critical finding); stderr: ${scan.stderr}`);
let report;
try {
  report = JSON.parse(scan.stdout);
} catch {
  failures.push(`scan did not print JSON: ${scan.stdout.slice(0, 200)}`);
}
if (report) {
  const names = report.configs.flatMap((c) => c.servers.map((s) => `${c.harness}/${s.name}/${s.riskLevel}`)).sort();
  const want = ["Claude Code/remote-docs/not-scanned", "Claude Code/runs-commands/critical", "Devin/fetch/not-scanned"];
  expect(JSON.stringify(names) === JSON.stringify(want), `servers ${JSON.stringify(names)}, expected ${JSON.stringify(want)}`);
}
expect(hashes() === before, "the scan changed a file in the fixture workspace");

const text = run("scan", "--workspace", fixture, "--no-global");
expect(text.status === 1 && text.stdout.includes("[CRITICAL] runs-commands"), `text output unexpected: ${text.stdout.slice(0, 300)}`);
expect(run("--help").status === 0, "--help did not exit 0");
expect(run("help").status === 0, "help did not exit 0");
expect(run("scan", "--nope").status === 2, "an unknown option did not exit 2");
for (const args of [
  ["--help", "--bogus"],
  ["--help", "-Z"],
  ["--version", "--unknown=1"],
  ["help", "--bogus"],
  ["scan", "--help", "--bogus"],
  ["feedback", "--help", "--bogus"],
  ["audit-log", "--help", "--bogus"],
  ["check-update", "--help", "--bogus"],
  ["update", "--help", "-Z"],
]) {
  const bad = run(...args);
  expect(bad.status === 2 && bad.stderr.length > 0, `${args.join(" ")} did not fail closed: exit ${bad.status} stderr ${bad.stderr.slice(0, 120)}`);
}

// The feedback command prints a pre-filled link and a draft, and sends nothing.
const feedback = run("feedback", "--bug", "--title", "Check", "--message", "CLI check", "--no-open");
expect(feedback.status === 0, "feedback did not exit 0: " + feedback.stderr);
expect(
  /https:\/\/github\.com\/ShatteredSovereign\/sovereign-mcp-auditor\/issues\/new\?template=bug_report\.yml&title=Check/.test(feedback.stdout) &&
    feedback.stdout.includes("nothing has been sent"),
  "feedback output unexpected: " + feedback.stdout.slice(0, 300),
);
expect(run("feedback", "--bogus").status === 2, "a bad feedback option did not exit 2");

if (failures.length > 0) {
  console.error("CLI check FAILED:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("CLI check passed.");
