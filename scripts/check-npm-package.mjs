#!/usr/bin/env node
/**
 * npm package gate, run in CI on every OS after `npm run compile`.
 *
 * 1. `npm pack` the real tarball and check its file list and manifest against
 *    src/npmPackageRules.ts (no sources, tests or maps; the CLI and its worker
 *    present; a clean shebang; no runtime dependencies).
 * 2. Install that tarball into an empty project, as `npx sovereign-mcp-auditor`
 *    would, and run the installed command: --version, scan --help, a text scan,
 *    a JSON scan and a SARIF scan of a copy of the fixture workspace, plus the
 *    exit codes.
 *
 * Nothing here touches the network except npm's own install of a local file,
 * and nothing is written outside a temporary folder that is removed at the end.
 * Commands are single strings run through the shell so that npm's .cmd shims
 * work on Windows without passing an argument list to a shell.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { checkNpmPackage } = require("../out/npmPackageRules.js");

const repo = resolve(import.meta.dirname, "..");
const failures = [];
const expect = (ok, message) => ok || failures.push(message);

/** Run one command line; never throws. `env` adds to the environment. */
function sh(command, cwd, env = {}) {
  const result = spawnSync(command, { cwd, encoding: "utf-8", shell: true, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const scratch = mkdtempSync(join(tmpdir(), "sma-npm-"));
try {
  main();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error("npm package check FAILED:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

function main() {
  const dest = join(scratch, "pack");
  mkdirSync(dest);
  // --ignore-scripts: the compile already ran, and prepack would run it again.
  const pack = sh(`npm pack --json --ignore-scripts --pack-destination "${dest}"`, repo);
  if (pack.status !== 0) return failures.push(`npm pack failed: ${pack.stderr.slice(0, 500)}`);
  const [info] = JSON.parse(pack.stdout);
  const tarball = join(dest, info.filename);
  const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf-8"));

  const project = join(scratch, "project");
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "smoke", private: true }));
  const install = sh(`npm install "${tarball}" --no-audit --no-fund --ignore-scripts --loglevel=error`, project);
  if (install.status !== 0) return failures.push(`installing the tarball failed: ${install.stderr.slice(0, 500)}`);

  const installed = join(project, "node_modules", manifest.name);
  const binTarget = manifest.bin[manifest.name].replace(/^\.\//, "");
  const binFirstLine = readFileSync(join(installed, binTarget), "utf-8").split("\n")[0];
  const problems = checkNpmPackage({ files: info.files.map((f) => f.path), manifest: JSON.parse(readFileSync(join(installed, "package.json"), "utf-8")), binFirstLine });
  for (const problem of problems) failures.push(problem);

  const modules = readdirSync(join(project, "node_modules")).filter((name) => !name.startsWith("."));
  expect(JSON.stringify(modules) === JSON.stringify([manifest.name]), `installing pulled in other packages: ${modules.join(", ")}`);

  smoke(project, manifest.version, info);
}

function smoke(project, version, info) {
  const sample = join(project, "sample");
  cpSync(join(repo, "test", "fixtures", "cli-workspace"), sample, { recursive: true });
  const run = (args) => sh(`npx --no-install sovereign-mcp-auditor ${args}`, project, { NO_COLOR: "1" });

  const ver = run("--version");
  expect(ver.status === 0 && ver.stdout.trim() === version, `--version printed '${ver.stdout.trim()}' (exit ${ver.status}), expected ${version}`);
  const help = run("scan --help");
  expect(help.status === 0 && help.stdout.includes("Usage: sovereign-mcp-auditor scan") && help.stdout.includes("--format"), `scan --help unexpected (exit ${help.status}): ${help.stdout.slice(0, 200)}`);
  expect(run("").status === 2, "running with no command did not exit 2");

  const text = run("scan --workspace sample --no-global");
  expect(text.status === 1 && text.stdout.includes("[CRITICAL] runs-commands"), `text scan unexpected (exit ${text.status}): ${text.stdout.slice(0, 300)} ${text.stderr.slice(0, 300)}`);

  const json = run("scan --workspace sample --no-global --format json");
  expect(json.status === 1 && JSON.parse(json.stdout || "{}").kind === "static-scan", `json scan unexpected (exit ${json.status})`);

  const sarif = run("scan --workspace sample --no-global --format sarif");
  checkSarif(sarif, project);
  expect(run("scan --workspace sample --no-global --format sarif --fail-on none").status === 0, "--fail-on none did not exit 0");
  expect(run("scan --workspace sample --no-global --fail-on bogus").status === 2, "an unknown --fail-on level did not exit 2");

  console.log(`npm package check: ${info.entryCount} files, ${(info.size / 1024).toFixed(0)} kB packed, ${(info.unpackedSize / 1024).toFixed(0)} kB unpacked, no runtime dependencies.`);
}

function checkSarif(result, project) {
  expect(result.status === 1, `sarif scan exit ${result.status}, expected 1; stderr: ${result.stderr.slice(0, 300)}`);
  let log;
  try {
    log = JSON.parse(result.stdout);
  } catch {
    return failures.push(`sarif scan did not print JSON: ${result.stdout.slice(0, 200)}`);
  }
  const run = log.runs?.[0];
  expect(log.version === "2.1.0" && typeof log.$schema === "string", "sarif log has no version 2.1.0 and $schema");
  expect(run?.tool?.driver?.name === "sovereign-mcp-auditor" && run.tool.driver.rules.length > 0, "sarif log has no tool or rules");
  expect(run?.results?.length > 0, "sarif log has no results for the poisoned fixture");
  const uris = (run?.results ?? []).map((r) => r.locations?.[0]?.physicalLocation?.artifactLocation?.uri);
  expect(uris.every((u) => u === "runs-commands.js"), `sarif locations are not relative to the workspace: ${[...new Set(uris)].join(", ")}`);
  expect(!result.stdout.includes(project), "sarif log contains the absolute path of the temporary project");
}
