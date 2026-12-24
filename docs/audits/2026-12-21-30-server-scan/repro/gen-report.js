#!/usr/bin/env node
const fs = require("fs");
const path = require("path");

const OUT_DIR = process.env.OUT_DIR || path.resolve(__dirname, "..");
const r = JSON.parse(fs.readFileSync(path.join(OUT_DIR, "results.json"), "utf8"));
// results.json is an index: the per-server records (with every finding) live in the
// files named by serverParts, so each committed file stays under the 1 MiB scan limit.
r.servers = r.serverParts.flatMap(
  (name) => JSON.parse(fs.readFileSync(path.join(OUT_DIR, name), "utf8")).servers,
);
const S = r.servers, A = r.aggregate, M = r.meta;
const sorted = [...S].sort(
  (a, b) =>
    b.productionOnly.critical - a.productionOnly.critical ||
    b.productionOnly.high - a.productionOnly.high ||
    b.productionOnly.medium - a.productionOnly.medium
);
const fmt = (n) => (n == null ? "n/a" : n.toLocaleString("en-US"));

let o = "";
o += "# MCP server static audit: 30 popular public servers scanned with sovereign-mcp-auditor\n\n";
o += "Run on Dec 21, 2026 (America/Chicago). Every number below comes from the scanner's own output in results.json. Nothing is estimated.\n\n";
o += "## Headline\n\n";
o += "- Servers audited: **" + A.serversAudited + "**, " + fmt(A.filesScanned) + " source files (JS/TS, Python, Go).\n";
o += "- Scanner-reported totals across every scanned file (tests and tooling included): **" + A.allFiles.critical + " critical, " + A.allFiles.high + " high, " + fmt(A.allFiles.medium) + " medium**, plus " + fmt(A.allFiles.info) + " informational URL notes.\n";
o += "- Production code only (my path filter, rule below): **" + A.productionOnly.critical + " critical, " + A.productionOnly.high + " high, " + A.productionOnly.medium + " medium**.\n";
const pr = A.serversByProductionRisk;
o += "- Servers by worst production finding: " + (pr.critical || 0) + " critical, " + (pr.high || 0) + " high, " + (pr.medium || 0) + " medium, " + (pr.clean || 0) + " clean.\n";
const cat = (c) => S.filter((s) => s.findings.some((f) => f.scope === "production" && f.category === c && f.severity !== "info")).map((s) => s.name);
o += "- " + cat("shell-execution").length + " of 30 servers contain production code that starts other programs (shell-execution rule). " + cat("file-deletion").length + " delete files. " + cat("env-access").length + " read environment variables. " + cat("outbound-network").length + " make outbound network calls the scanner can see.\n";
const clean = S.filter((s) => s.productionOnly.critical + s.productionOnly.high === 0).map((s) => s.name);
o += "- " + clean.length + " servers have no critical or high finding in production code: " + clean.join(", ") + ".\n\n";
o += "**What this does and does not mean.** The scanner is static pattern matching. A critical finding says the code can run other programs or execute dynamic code, not that it is exploitable. Many of these servers are built to run commands or touch files (Desktop Commander, the Blender and Kubernetes servers). The useful output is an inventory of what each server can do before you hand it to an agent.\n\n";

o += "## Before vs After: 3 scanner false-positive rules fixed\n\n";
o += "The first scan run (v0.1.7 at commit `b7ba804`) surfaced 23 false positives across three rules when I read the source lines behind the findings. Before publishing, I fixed all three rules in [PR #27](https://github.com/ShatteredSovereign/sovereign-mcp-auditor/pull/27) (merged at `" + M.scanner.commit.slice(0, 7) + "`) and re-ran the exact same 30 server commits:\n\n";
o += "| Rule (production code) | Before (`b7ba804`) | After (`" + M.scanner.commit.slice(0, 7) + "`) | What changed |\n";
o += "|---|---|---|---|\n";
o += "| `privilege-escalation` (critical) | 13 (13 FP, 0 TP) | **0** (0 FP, 0 TP) | Dropped all 13 `sudo apt install` docstring/error-hint FPs in Serena; still catches real `sudo`/`su`/`pkexec`/`chmod +s`/`setuid` in execution contexts |\n";
o += "| `hardcoded-credential` (high) | 7 (6 FP, 1 TP) | **4** (2 real keys, 2 PEM header checks) | Dropped all 6 env-var/header/error-code FPs (moving 4 servers out of High); kept Figma's `phc_` key, newly caught a literal Google CrUX `AIza...` API key in `chrome-devtools-mcp` (`src/tools/performance.ts:375`), and fixed PEM `BEGIN PRIVATE KEY` matching (2 validation-check lines in `mongodb-mcp-server`) |\n";
o += "| `dynamic-code` (critical) | 8 (4 FP, 4 TP) | **8** (0 FP, 8 TP) | Dropped all 4 string-literal FPs (Blender `safe_mode.py` descriptions and MongoDB's embedded HTML bundle); kept all 4 original `exec`/`eval` TPs and newly caught 4 real Python `compile()` calls in `mcp-for-blender` |\n";
o += "| **Total production C / H / M** | **78 / 162 / 725** | **" + A.productionOnly.critical + " / " + A.productionOnly.high + " / " + A.productionOnly.medium + "** | 23 false positives eliminated across the 3 rules; every real true-positive catch preserved |\n\n";

o += "## Method\n\n";
o += "- Scanner: sovereign-mcp-auditor " + M.scanner.version + ", commit `" + M.scanner.commit + "` (" + M.scanner.repo + "). Built from source with `npm ci && npm run build`.\n";
o += "- Command: `" + M.scanner.command + "`. One run per repo clone, no per-repo tuning.\n";
o += "- How each server was fed in: " + M.scanner.note + "\n";
o += "- Repos were shallow-cloned on Dec 21, 2026; the exact commit for each is in the table.\n";
o += "- Scope split: " + M.productionScopeRule + "\n";
o += "- Limits: " + M.scannerLimits + "\n";
o += "- Server choice: the 7 current reference servers in modelcontextprotocol/servers, 5 well known archived reference servers (github, postgres, puppeteer, sqlite, slack) from modelcontextprotocol/servers-archived, and 18 third-party servers picked by popularity and by how much access they give an agent. Star counts are a snapshot from the GitHub API on the run date. For monorepos the stars are the repo's.\n";
o += "- Excluded after scanning: " + M.excluded[0].repo + " at " + M.excluded[0].commit.slice(0, 7) + ". " + M.excluded[0].reason + "\n\n";

o += "## Summary table\n\n";
o += "Production columns are critical / high / medium counts in non-test code. Scanner columns are the unfiltered numbers the CLI reports and its own risk label for the whole scanned folder.\n\n";
o += "| Server | Repo @ commit | Stars | Files | Production C / H / M | Scanner C / H / M | Scanner risk |\n|---|---|---|---|---|---|---|\n";
for (const s of sorted) {
  o += "| " + s.name + " | " + s.repo + " @ " + s.commit.slice(0, 7) + " | " + fmt(s.stars) + " | " + s.filesScanned + " | " + s.productionOnly.critical + " / " + s.productionOnly.high + " / " + s.productionOnly.medium + " | " + s.allFiles.critical + " / " + s.allFiles.high + " / " + s.allFiles.medium + " | " + s.scannerReportedRisk + " |\n";
}

o += "\n## Findings by rule (production code, excluding URL notes)\n\n| Severity | Rule | Findings | Servers |\n|---|---|---|---|\n";
Object.entries(A.productionCategories)
  .sort((a, b) => {
    const so = { critical: 0, high: 1, medium: 2 };
    const [sa] = a[0].split("|"), [sb] = b[0].split("|");
    return so[sa] - so[sb] || b[1].findings - a[1].findings;
  })
  .forEach(([k, v]) => {
    const [sv, c] = k.split("|");
    o += "| " + sv + " | " + c + " | " + v.findings + " | " + v.servers.length + " |\n";
  });

const find = (n, file, line) => {
  const s = S.find((x) => x.name === n);
  const f = s && s.findings.find((x) => x.file === file && x.line === line);
  if (!f) throw new Error("missing " + n + " " + file + ":" + line);
  return f;
};
const ex = [
  ["chrome-devtools-mcp", "src/BrowserManager.ts", 200, "On Linux with no DISPLAY set, the server runs a shell pipeline (execSync) that lists every process owned by the current user and cats each one's /proc/<pid>/environ to find a DISPLAY value. It is apparently there so Chrome can open a window, but it reads the environment of every process you own. Scanner rule: shell-execution, critical. (The hardened credential rule also caught a literal Google CrUX AIza... API key in src/tools/performance.ts:375, noted in source as intentionally public.)"],
  ["mcp-for-blender (blender-mcp)", "addon.py", 2684, "execute_code() runs exec(code, namespace) on Python sent to the Blender add-on. The docstring says 'Execute arbitrary Blender Python code' and a comment says 'This is powerful but potentially dangerous'. A regex blocks factory reset scripts and nothing else is visible at this line. The same code is duplicated at src/blender_mcp/bundled/addon.py:2684, alongside four compile() calls. Scanner rule: dynamic-code, critical. This server also has the highest production high count in the set (56)."],
  ["DesktopCommanderMCP", "src/terminal-manager.ts", 192, "Desktop Commander spawns processes from a configurable shell executable (spawn(spawnConfig.executable, ...)); src/search-manager.ts:289 spawns ripgrep. By design it is a shell and filesystem tool, and it carries 16 critical and 36 high findings in production code (tied with Serena at 16 critical after Serena's 13 sudo-hint false positives were fixed). Scanner rule: shell-execution, critical."],
  ["Figma-Context-MCP", "src/telemetry/client.ts", 10, "A PostHog project key is written into the source (the value starts with phc_). PostHog project keys are meant to be public and can only send events, so this is low impact, and alongside chrome-devtools-mcp's Google CrUX key it is one of only 2 literal keys in production code after eliminating all 6 env-var and header false positives. Scanner rule: hardcoded-credential, high."],
  ["fetch", "src/fetch/src/mcp_server_fetch/readability_js.py", 305, "The official reference fetch server starts child processes with subprocess.Popen (and subprocess.run at line 186) to run Node for readability extraction. The surrounding code kills the process tree on timeout and passes its own child environment (_child_env()). A reference server that fetches web pages still launches subprocesses on your machine. Scanner rule: shell-execution, critical."],
];

o += "\n## Five notable findings\n\nEach citation was checked against the cloned source at the commit in the table.\n\n";
ex.forEach((e, i) => {
  find(e[0], e[1], e[2]);
  const s = S.find((x) => x.name === e[0]);
  o += (i + 1) + ". **" + e[0] + "** (" + s.repo + " @ " + s.commit.slice(0, 7) + "), " + e[1] + ":" + e[2] + ". " + e[3] + "\n";
});

o += "\n## Remaining non-hostile findings checked by reading the source\n\n";
o += "- `obfuscation`: 2 of 2 are non-hostile (a vendored minified jquery.min.js in Serena's dashboard, and the embedded HTML UI bundle in mongodb-mcp-server's `packages/ui/src/lib/tools/list-databases.ts`).\n";
o += "- `broad-file-access`: 7 of 7 are real absolute-path reads, all in Desktop Commander's system info code (`/etc/os-release`, `/etc/shells`, `/proc/mounts`, `/proc/1/environ` and similar). They read system facts, not user files.\n\n";

o += "## Servers with nothing critical or high in production code\n\n";
S.filter((s) => s.productionOnly.critical + s.productionOnly.high === 0).forEach((s) => {
  o += "- " + s.name + ": " + s.filesScanned + " files, " + s.productionOnly.medium + " medium" + (s.productionOnly.medium ? " (" + Object.entries(s.productionOnly.categories).map(([k, v]) => k + " " + v).join(", ") + ")" : "") + "\n";
});

o += "\n## Reproduce\n\n- The scripts are in `repro/`: `units.json` (server list with repo and source path), `run-audit.js` (generates the config, runs the CLI per repo), `classify.js` (adds the test/production split), `gen-results.js` (builds `results.json`), and `gen-report.js` (builds `report.md`). Configure paths via `WORKDIR`, `REPOS_DIR`, `SCANNER_DIR`, `SCANNER_CLI`, and `OUT_DIR` env vars (or use the relative defaults).\n";
o += "- `results.json` holds the metadata and aggregate totals, and names the `results-servers-*.json` parts in `serverParts`. Together the parts have every finding (severity, category, file, line, snippet, scope) for every server. The records are split across parts so each committed file stays under 1 MiB and repository scanners read all of it.\n";

fs.writeFileSync(path.join(OUT_DIR, "report.md"), o);
console.log("Wrote report.md:", o.length, "chars");
