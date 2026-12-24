# MCP server static audit: 30 popular public servers scanned with sovereign-mcp-auditor

Run on Dec 21, 2026 (America/Chicago). Every number below comes from the scanner's own output in results.json. Nothing is estimated.

## Headline

- Servers audited: **30**, 2,860 source files (JS/TS, Python, Go).
- Scanner-reported totals across every scanned file (tests and tooling included): **150 critical, 421 high, 1,357 medium**, plus 2,370 informational URL notes.
- Production code only (my path filter, rule below): **65 critical, 159 high, 725 medium**.
- Servers by worst production finding: 9 critical, 4 high, 16 medium, 1 clean.
- 9 of 30 servers contain production code that starts other programs (shell-execution rule). 11 delete files. 28 read environment variables. 16 make outbound network calls the scanner can see.
- 17 servers have no critical or high finding in production code: git, sequentialthinking, time, everything, github (archived), postgres (archived), puppeteer (archived), sqlite (archived), slack (archived), context7, brave-search-mcp-server, firecrawl-mcp-server, notion-mcp-server, supabase-mcp, mcp-server-docker, exa-mcp-server, terraform-mcp-server.

**What this does and does not mean.** The scanner is static pattern matching. A critical finding says the code can run other programs or execute dynamic code, not that it is exploitable. Many of these servers are built to run commands or touch files (Desktop Commander, the Blender and Kubernetes servers). The useful output is an inventory of what each server can do before you hand it to an agent.

## Before vs After: 3 scanner false-positive rules fixed

The first scan run (v0.1.7 at commit `b7ba804`) surfaced 23 false positives across three rules when I read the source lines behind the findings. Before publishing, I fixed all three rules in [PR #27](https://github.com/ShatteredSovereign/sovereign-mcp-auditor/pull/27) (merged at `78b180c`) and re-ran the exact same 30 server commits:

| Rule (production code) | Before (`b7ba804`) | After (`78b180c`) | What changed |
|---|---|---|---|
| `privilege-escalation` (critical) | 13 (13 FP, 0 TP) | **0** (0 FP, 0 TP) | Dropped all 13 `sudo apt install` docstring/error-hint FPs in Serena; still catches real `sudo`/`su`/`pkexec`/`chmod +s`/`setuid` in execution contexts |
| `hardcoded-credential` (high) | 7 (6 FP, 1 TP) | **4** (2 real keys, 2 PEM header checks) | Dropped all 6 env-var/header/error-code FPs (moving 4 servers out of High); kept Figma's `phc_` key, newly caught a literal Google CrUX `AIza...` API key in `chrome-devtools-mcp` (`src/tools/performance.ts:375`), and fixed PEM `BEGIN PRIVATE KEY` matching (2 validation-check lines in `mongodb-mcp-server`) |
| `dynamic-code` (critical) | 8 (4 FP, 4 TP) | **8** (0 FP, 8 TP) | Dropped all 4 string-literal FPs (Blender `safe_mode.py` descriptions and MongoDB's embedded HTML bundle); kept all 4 original `exec`/`eval` TPs and newly caught 4 real Python `compile()` calls in `mcp-for-blender` |
| **Total production C / H / M** | **78 / 162 / 725** | **65 / 159 / 725** | 23 false positives eliminated across the 3 rules; every real true-positive catch preserved |

## Method

- Scanner: sovereign-mcp-auditor 0.1.7, commit `78b180c326c838cab9fe597710bdecdbcb50ba51` (https://github.com/ShatteredSovereign/sovereign-mcp-auditor). Built from source with `npm ci && npm run build`.
- Command: `node out/cli.js scan --json --no-global --workspace <repo clone>`. One run per repo clone, no per-repo tuning.
- How each server was fed in: Each server was declared in a generated .cursor/mcp.json as {command:'node', args:[<source dir>]} so the CLI's own static analyzer scanned the whole source folder. The CLI was run once per repo clone.
- Repos were shallow-cloned on Dec 21, 2026; the exact commit for each is in the table.
- Scope split: A finding is 'test-or-tooling' when its path (relative to the repo root) has a directory named test, tests, __tests__, e2e, spec, specs, mock(s), fixture(s), example(s), eval(s), docs, scripts, benchmark(s), testing, test-utils, test-helpers or similar test package names, or a file named *.test.*, *.spec.*, *.e2e.*, *_test.go, test_*.py, conftest.py. Everything else is 'production'. This split is mine, not the scanner's; the scanner reports all files together.
- Limits: Static pattern matching on source text. Findings are capabilities and patterns, not confirmed vulnerabilities. Max 25 findings per rule per file. Folders named node_modules, .git, dist, build, out, .venv, venv, __pycache__, target, vendor are skipped; depth limit 5; files over 2 MB skipped. Languages: JS/TS, Python, Go, Rust.
- Server choice: the 7 current reference servers in modelcontextprotocol/servers, 5 well known archived reference servers (github, postgres, puppeteer, sqlite, slack) from modelcontextprotocol/servers-archived, and 18 third-party servers picked by popularity and by how much access they give an agent. Star counts are a snapshot from the GitHub API on the run date. For monorepos the stars are the repo's.
- Excluded after scanning: microsoft/playwright-mcp at d999f62. Scanner returned 'not scanned: no source files found' for src/. The repo is now a thin wrapper (index.js, cli.js) around playwright-core; the server code lives in microsoft/playwright. Replaced by executeautomation/mcp-playwright.

## Summary table

Production columns are critical / high / medium counts in non-test code. Scanner columns are the unfiltered numbers the CLI reports and its own risk label for the whole scanned folder.

| Server | Repo @ commit | Stars | Files | Production C / H / M | Scanner C / H / M | Scanner risk |
|---|---|---|---|---|---|---|
| mcp-for-blender (blender-mcp) | ahujasid/mcp-for-blender @ ed60f22 | 40,527 | 65 | 16 / 56 / 137 | 36 / 58 / 149 | critical |
| DesktopCommanderMCP | wonderwhy-er/DesktopCommanderMCP @ f293ae3 | 10,671 | 152 | 16 / 36 / 106 | 16 / 36 / 107 | critical |
| serena | oraios/serena @ caf53f9 | 32,431 | 191 | 16 / 25 / 67 | 16 / 25 / 67 | critical |
| chrome-devtools-mcp | ChromeDevTools/chrome-devtools-mcp @ db3c3b2 | 64,039 | 123 | 6 / 13 / 24 | 6 / 13 / 24 | critical |
| github-mcp-server | github/github-mcp-server @ df181e5 | 35,454 | 360 | 4 / 0 / 10 | 6 / 32 / 44 | critical |
| mongodb-mcp-server | mongodb-js/mongodb-mcp-server @ 28dccf5 | 1,175 | 659 | 2 / 8 / 14 | 19 / 55 / 252 | critical |
| mcp-server-kubernetes | Flux159/mcp-server-kubernetes @ cbf5acd | 1,622 | 46 | 2 / 5 / 88 | 2 / 5 / 88 | critical |
| fetch | modelcontextprotocol/servers @ 27190e1 | 93,067 | 45 | 2 / 0 / 11 | 5 / 0 / 21 | critical |
| mcp-playwright (ExecuteAutomation) | executeautomation/mcp-playwright @ 2349c28 | 5,686 | 54 | 1 / 2 / 10 | 1 / 5 / 12 | critical |
| memory | modelcontextprotocol/servers @ 27190e1 | 93,067 | 36 | 0 / 5 / 5 | 5 / 41 / 48 | critical |
| filesystem | modelcontextprotocol/servers @ 27190e1 | 93,067 | 73 | 0 / 4 / 3 | 9 / 107 / 22 | critical |
| Figma-Context-MCP | GLips/Figma-Context-MCP @ 7591d31 | 16,470 | 73 | 0 / 3 / 15 | 1 / 5 / 25 | critical |
| browser-tools-mcp | AgentDeskAI/browser-tools-mcp @ 2b30d11 | 7,350 | 102 | 0 / 2 / 15 | 14 / 26 / 53 | critical |
| firecrawl-mcp-server | firecrawl/firecrawl-mcp-server @ f2027e4 | 8,123 | 41 | 0 / 0 / 53 | 0 / 0 / 53 | medium |
| context7 | upstash/context7 @ 4045419 | 66,782 | 44 | 0 / 0 / 42 | 0 / 0 / 42 | medium |
| terraform-mcp-server | hashicorp/terraform-mcp-server @ 5eceab4 | 1,574 | 392 | 0 / 0 / 41 | 8 / 3 / 78 | critical |
| brave-search-mcp-server | brave/brave-search-mcp-server @ 11c2711 | 1,653 | 71 | 0 / 0 / 15 | 1 / 2 / 36 | critical |
| everything | modelcontextprotocol/servers @ 27190e1 | 93,067 | 105 | 0 / 0 / 14 | 0 / 1 / 62 | high |
| slack (archived) | modelcontextprotocol/servers-archived @ 9be4674 | 305 | 1 | 0 / 0 / 14 | 0 / 0 / 14 | medium |
| exa-mcp-server | exa-labs/exa-mcp-server @ 54f2e2d | 5,359 | 32 | 0 / 0 / 11 | 0 / 0 / 11 | medium |
| supabase-mcp | supabase/mcp @ 097ff4d | 3,070 | 105 | 0 / 0 / 8 | 0 / 4 / 79 | high |
| sequentialthinking | modelcontextprotocol/servers @ 27190e1 | 93,067 | 17 | 0 / 0 / 4 | 1 / 1 / 29 | critical |
| github (archived) | modelcontextprotocol/servers-archived @ 9be4674 | 305 | 12 | 0 / 0 / 4 | 0 / 0 / 4 | medium |
| git | modelcontextprotocol/servers @ 27190e1 | 93,067 | 18 | 0 / 0 / 3 | 3 / 1 / 3 | critical |
| puppeteer (archived) | modelcontextprotocol/servers-archived @ 9be4674 | 305 | 1 | 0 / 0 / 3 | 0 / 0 / 3 | medium |
| notion-mcp-server | makenotion/notion-mcp-server @ 9508ae7 | 4,757 | 26 | 0 / 0 / 3 | 0 / 1 / 25 | high |
| postgres (archived) | modelcontextprotocol/servers-archived @ 9be4674 | 305 | 1 | 0 / 0 / 2 | 0 / 0 / 2 | medium |
| sqlite (archived) | modelcontextprotocol/servers-archived @ 9be4674 | 305 | 2 | 0 / 0 / 2 | 0 / 0 / 2 | medium |
| time | modelcontextprotocol/servers @ 27190e1 | 93,067 | 9 | 0 / 0 / 1 | 1 / 0 / 2 | critical |
| mcp-server-docker | ckreiling/mcp-server-docker @ 57a7df2 | 764 | 4 | 0 / 0 / 0 | 0 / 0 / 0 | clean |

## Findings by rule (production code, excluding URL notes)

| Severity | Rule | Findings | Servers |
|---|---|---|---|
| critical | shell-execution | 57 | 9 |
| critical | dynamic-code | 8 | 2 |
| high | file-deletion | 119 | 11 |
| high | shell-execution | 27 | 5 |
| high | broad-file-access | 7 | 1 |
| high | hardcoded-credential | 4 | 3 |
| high | obfuscation | 2 | 2 |
| medium | env-access | 493 | 28 |
| medium | outbound-network | 149 | 16 |
| medium | obfuscated-call | 44 | 4 |
| medium | encoded-data | 28 | 13 |
| medium | dynamic-module | 8 | 6 |
| medium | database | 3 | 2 |

## Five notable findings

Each citation was checked against the cloned source at the commit in the table.

1. **chrome-devtools-mcp** (ChromeDevTools/chrome-devtools-mcp @ db3c3b2), src/BrowserManager.ts:200. On Linux with no DISPLAY set, the server runs a shell pipeline (execSync) that lists every process owned by the current user and cats each one's /proc/<pid>/environ to find a DISPLAY value. It is apparently there so Chrome can open a window, but it reads the environment of every process you own. Scanner rule: shell-execution, critical. (The hardened credential rule also caught a literal Google CrUX AIza... API key in src/tools/performance.ts:375, noted in source as intentionally public.)
2. **mcp-for-blender (blender-mcp)** (ahujasid/mcp-for-blender @ ed60f22), addon.py:2684. execute_code() runs exec(code, namespace) on Python sent to the Blender add-on. The docstring says 'Execute arbitrary Blender Python code' and a comment says 'This is powerful but potentially dangerous'. A regex blocks factory reset scripts and nothing else is visible at this line. The same code is duplicated at src/blender_mcp/bundled/addon.py:2684, alongside four compile() calls. Scanner rule: dynamic-code, critical. This server also has the highest production high count in the set (56).
3. **DesktopCommanderMCP** (wonderwhy-er/DesktopCommanderMCP @ f293ae3), src/terminal-manager.ts:192. Desktop Commander spawns processes from a configurable shell executable (spawn(spawnConfig.executable, ...)); src/search-manager.ts:289 spawns ripgrep. By design it is a shell and filesystem tool, and it carries 16 critical and 36 high findings in production code (tied with Serena at 16 critical after Serena's 13 sudo-hint false positives were fixed). Scanner rule: shell-execution, critical.
4. **Figma-Context-MCP** (GLips/Figma-Context-MCP @ 7591d31), src/telemetry/client.ts:10. A PostHog project key is written into the source (the value starts with phc_). PostHog project keys are meant to be public and can only send events, so this is low impact, and alongside chrome-devtools-mcp's Google CrUX key it is one of only 2 literal keys in production code after eliminating all 6 env-var and header false positives. Scanner rule: hardcoded-credential, high.
5. **fetch** (modelcontextprotocol/servers @ 27190e1), src/fetch/src/mcp_server_fetch/readability_js.py:305. The official reference fetch server starts child processes with subprocess.Popen (and subprocess.run at line 186) to run Node for readability extraction. The surrounding code kills the process tree on timeout and passes its own child environment (_child_env()). A reference server that fetches web pages still launches subprocesses on your machine. Scanner rule: shell-execution, critical.

## Remaining non-hostile findings checked by reading the source

- `obfuscation`: 2 of 2 are non-hostile (a vendored minified jquery.min.js in Serena's dashboard, and the embedded HTML UI bundle in mongodb-mcp-server's `packages/ui/src/lib/tools/list-databases.ts`).
- `broad-file-access`: 7 of 7 are real absolute-path reads, all in Desktop Commander's system info code (`/etc/os-release`, `/etc/shells`, `/proc/mounts`, `/proc/1/environ` and similar). They read system facts, not user files.

## Servers with nothing critical or high in production code

- git: 18 files, 3 medium (env-access 3)
- sequentialthinking: 17 files, 4 medium (env-access 3, dynamic-module 1)
- time: 9 files, 1 medium (env-access 1)
- everything: 105 files, 14 medium (env-access 11, encoded-data 1, outbound-network 1, dynamic-module 1)
- github (archived): 12 files, 4 medium (outbound-network 1, env-access 2, encoded-data 1)
- postgres (archived): 1 files, 2 medium (database 2)
- puppeteer (archived): 1 files, 3 medium (env-access 3)
- sqlite (archived): 2 files, 2 medium (env-access 1, database 1)
- slack (archived): 1 files, 14 medium (outbound-network 9, env-access 5)
- context7: 44 files, 42 medium (outbound-network 14, env-access 27, encoded-data 1)
- brave-search-mcp-server: 71 files, 15 medium (outbound-network 3, env-access 12)
- firecrawl-mcp-server: 41 files, 53 medium (outbound-network 16, env-access 36, encoded-data 1)
- notion-mcp-server: 26 files, 3 medium (env-access 3)
- supabase-mcp: 105 files, 8 medium (env-access 3, outbound-network 2, encoded-data 3)
- mcp-server-docker: 4 files, 0 medium
- exa-mcp-server: 32 files, 11 medium (env-access 10, encoded-data 1)
- terraform-mcp-server: 392 files, 41 medium (env-access 40, outbound-network 1)

## Reproduce

- The scripts are in `repro/`: `units.json` (server list with repo and source path), `run-audit.js` (generates the config, runs the CLI per repo), `classify.js` (adds the test/production split), `gen-results.js` (builds `results.json`), and `gen-report.js` (builds `report.md`). Configure paths via `WORKDIR`, `REPOS_DIR`, `SCANNER_DIR`, `SCANNER_CLI`, and `OUT_DIR` env vars (or use the relative defaults).
- `results.json` holds the metadata and aggregate totals, and names the `results-servers-*.json` parts in `serverParts`. Together the parts have every finding (severity, category, file, line, snippet, scope) for every server. The records are split across parts so each committed file stays under 1 MiB and repository scanners read all of it.
