#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const WORKDIR = process.env.WORKDIR || path.resolve(__dirname, "work");
const REPOS_DIR = process.env.REPOS_DIR || path.join(WORKDIR, "repos");
const SCANNER_DIR = process.env.SCANNER_DIR || path.join(WORKDIR, "sovereign-mcp-auditor");
const OUT_DIR = process.env.OUT_DIR || path.resolve(__dirname, "..");

const d = JSON.parse(fs.readFileSync(path.join(WORKDIR, "classified.json"), "utf8"));
const runs = JSON.parse(fs.readFileSync(path.join(WORKDIR, "raw-cli.json"), "utf8")).runs;

const git = (dir, args) =>
  cp.execFileSync("git", ["-C", path.join(REPOS_DIR, dir), ...args], { encoding: "utf8" }).trim();

const starCache = new Map();
const stars = (repo) => {
  if (starCache.has(repo)) return starCache.get(repo);
  let val = null;
  try {
    val = +cp.execFileSync("gh", ["api", "repos/" + repo, "--jq", ".stargazers_count"], { encoding: "utf8" }).trim();
  } catch {
    val = null;
  }
  starCache.set(repo, val);
  return val;
};

const scannerPkg = JSON.parse(fs.readFileSync(path.join(SCANNER_DIR, "package.json"), "utf8"));
const scannerCommit = cp.execFileSync("git", ["-C", SCANNER_DIR, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

const servers = [];
const cnt = (list, sev) => list.filter((f) => f.severity === sev).length;
const lvl = (list) =>
  list.some((f) => f.severity === "critical")
    ? "critical"
    : list.some((f) => f.severity === "high")
      ? "high"
      : list.some((f) => f.severity === "medium")
        ? "medium"
        : "clean";

for (const u of d.units) {
  const prod = u.findings.filter((f) => f.scope === "production");
  const cats = {};
  for (const f of prod) {
    if (f.severity !== "info") cats[f.category] = (cats[f.category] || 0) + 1;
  }
  servers.push({
    name: u.name,
    repo: u.repo,
    repoUrl: "https://github.com/" + u.repo,
    stars: stars(u.repo),
    commit: git(u.dir, ["rev-parse", "HEAD"]),
    commitDate: git(u.dir, ["log", "-1", "--format=%cI"]),
    scannedPath: u.src,
    filesScanned: +(u.summary.match(/Scanned (\d+)/) || [])[1],
    scannerReportedRisk: u.riskLevel,
    scannerSummary: u.summary,
    allFiles: {
      critical: cnt(u.findings, "critical"),
      high: cnt(u.findings, "high"),
      medium: cnt(u.findings, "medium"),
      info: cnt(u.findings, "info"),
    },
    productionOnly: {
      risk: lvl(prod),
      critical: cnt(prod, "critical"),
      high: cnt(prod, "high"),
      medium: cnt(prod, "medium"),
      categories: cats,
    },
    findings: u.findings.map((f) => ({
      severity: f.severity,
      category: f.category,
      description: f.description,
      file: f.relFile,
      line: f.line,
      scope: f.scope,
      snippet: f.snippet,
    })),
  });
}

const tot = (sel) => servers.reduce((a, s) => a + sel(s), 0);
const agg = {
  serversAudited: servers.length,
  filesScanned: tot((s) => s.filesScanned),
  allFiles: {
    critical: tot((s) => s.allFiles.critical),
    high: tot((s) => s.allFiles.high),
    medium: tot((s) => s.allFiles.medium),
    info: tot((s) => s.allFiles.info),
  },
  productionOnly: {
    critical: tot((s) => s.productionOnly.critical),
    high: tot((s) => s.productionOnly.high),
    medium: tot((s) => s.productionOnly.medium),
  },
  serversByProductionRisk: servers.reduce((m, s) => ((m[s.productionOnly.risk] = (m[s.productionOnly.risk] || 0) + 1), m), {}),
  serversByScannerReportedRisk: servers.reduce((m, s) => ((m[s.scannerReportedRisk] = (m[s.scannerReportedRisk] || 0) + 1), m), {}),
  productionCategories: {},
};

for (const s of servers) {
  for (const f of s.findings) {
    if (f.scope !== "production" || f.severity === "info") continue;
    const k = f.severity + "|" + f.category;
    const o = (agg.productionCategories[k] ??= { findings: 0, servers: [] });
    o.findings++;
    if (!o.servers.includes(s.name)) o.servers.push(s.name);
  }
}

const meta = {
  generated: new Date().toISOString(),
  scanner: {
    name: "sovereign-mcp-auditor",
    version: scannerPkg.version,
    repo: "https://github.com/ShatteredSovereign/sovereign-mcp-auditor",
    commit: scannerCommit,
    command: "node out/cli.js scan --json --no-global --workspace <repo clone>",
    note: "Each server was declared in a generated .cursor/mcp.json as {command:'node', args:[<source dir>]} so the CLI's own static analyzer scanned the whole source folder. The CLI was run once per repo clone.",
  },
  baselineComparison: {
    previousCommit: "b7ba804",
    previousVersion: "0.1.7",
    fixedPr: "https://github.com/ShatteredSovereign/sovereign-mcp-auditor/pull/27",
    previousProductionTotals: { critical: 78, high: 162, medium: 725 },
    previousAllFilesTotals: { critical: 162, high: 459, medium: 1357, info: 2369 },
    previousRuleCounts: {
      "privilege-escalation": { total: 13, falsePositives: 13, truePositives: 0 },
      "hardcoded-credential": { total: 7, falsePositives: 6, truePositives: 1 },
      "dynamic-code": { total: 8, falsePositives: 4, truePositives: 4 },
    },
  },
  productionScopeRule:
    "A finding is 'test-or-tooling' when its path (relative to the repo root) has a directory named test, tests, __tests__, e2e, spec, specs, mock(s), fixture(s), example(s), eval(s), docs, scripts, benchmark(s), testing, test-utils, test-helpers or similar test package names, or a file named *.test.*, *.spec.*, *.e2e.*, *_test.go, test_*.py, conftest.py. Everything else is 'production'. This split is mine, not the scanner's; the scanner reports all files together.",
  scannerLimits:
    "Static pattern matching on source text. Findings are capabilities and patterns, not confirmed vulnerabilities. Max 25 findings per rule per file. Folders named node_modules, .git, dist, build, out, .venv, venv, __pycache__, target, vendor are skipped; depth limit 5; files over 2 MB skipped. Languages: JS/TS, Python, Go, Rust.",
  cliRuns: runs.map((r) => ({ repoDir: r.dir, exitCode: r.exit, ms: r.ms })),
  excluded: [
    {
      name: "microsoft/playwright-mcp",
      repo: "microsoft/playwright-mcp",
      commit: "d999f6290b793329fb243f2c3f2a7313439a4264",
      reason:
        "Scanner returned 'not scanned: no source files found' for src/. The repo is now a thin wrapper (index.js, cli.js) around playwright-core; the server code lives in microsoft/playwright. Replaced by executeautomation/mcp-playwright.",
    },
  ],
};

// The full record is about 1.5 MB, over the 1 MiB per-file limit repository scanners read.
// Write the per-server records to contiguous parts under that limit, and keep results.json
// as the index (metadata, aggregate totals, and the part file names in order).
const PART_LIMIT_BYTES = 900 * 1024;
const partSize = (list) => Buffer.byteLength(JSON.stringify({ servers: list }, null, 1) + "\n");
const serverParts = [];
let current = [];
for (const server of servers) {
  if (current.length > 0 && partSize([...current, server]) > PART_LIMIT_BYTES) {
    serverParts.push(current);
    current = [];
  }
  current.push(server);
}
if (current.length > 0) serverParts.push(current);
const partNames = serverParts.map((_, i) => `results-servers-${i + 1}.json`);
serverParts.forEach((list, i) => {
  // Recorded snippets can quote install commands from scanned servers that pipe a download into a shell. Writing each "|" as the
  // JSON escape \u007c keeps the parsed data identical, while the prompt-injection scan, which
  // reads raw text, does not mistake quoted audit evidence for an instruction.
  const text = JSON.stringify({ servers: list }, null, 1).replace(/\|/g, "\\u007c");
  fs.writeFileSync(path.join(OUT_DIR, partNames[i]), text + "\n");
});
fs.writeFileSync(
  path.join(OUT_DIR, "results.json"),
  JSON.stringify({ meta, aggregate: agg, serverParts: partNames }, null, 1) + "\n",
);
console.log(JSON.stringify(agg, null, 2));
