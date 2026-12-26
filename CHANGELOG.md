# Changelog

## [Unreleased]

### Added

- CLI `help` is accepted as an alias of `--help`. Help and version succeed only when every argument belongs to that request.

### Fixed

- Unknown CLI flags fail closed on every entry point, including trailing flags after `--help`, `-h`, `help`, `--version` and `-v` (`--bogus`, `-Z`, `--unknown=1`). The command prints a stderr usage error and exits 2 instead of ignoring the extra flag.
- Hostile MCP inputs fail closed: plain JSON configs can no longer bypass the 1000-level nesting cap that `JSON.parse` does not enforce; JSON-RPC logging, proxy messages and audit JSONL skip payloads nested deeper than that cap; config files, audit logs and `--error-file` attachments that are not valid UTF-8 are refused; `--error-file` does not follow a symlink.
- Untrusted-input ReDoS tests: the worker hang detector is 60 s so a slow runner can finish timing every hostile input. The 250 ms budget is unchanged.
- ReDoS budget timing (`src/testSupport.ts`): the timing worker now warms up on a full-size hostile input, and an input that is far slower than the typical input is re-timed and judged by the median of five samples. A single GC pause or scheduler stall on a shared CI runner no longer fails the budget: `main` CI (9f3384e) failed on macOS / Node 24 with `escapeWindowsArgument` measured at 258.4 ms against the unchanged 250 ms budget, while the same call takes about 20-35 ms locally and passed on the other five jobs. The 250 ms and 100 ms budgets are unchanged, and a consistently slow input (a real ReDoS or quadratic path) is still reported as slow, with tests for both cases.

### Changed

- Public copy names Grok Build instead of Cursor in the README install notes, GitHub Pages landing page and issue templates. Technical identifiers such as `.cursor/mcp.json` and the `cursor` editor CLI are unchanged.
- README: a short Infinite Systems section links to the company home, the open-source packages page, and the live browser demos.
- Brand alignment with the public Sovereign identity (Crown emblem; restrained obsidian, deep-purple, muted-gold and emerald palette). The Traffic Inspector webview gains a Crown header and Sovereign tokens that follow VS Code's dark and light themes, with emerald for healthy calls, muted gold for slow calls and muted crimson for errors instead of the earlier bright status colors. The activity bar icon (`media/mcp-icon.svg`) is now a `currentColor` Crown with an audit magnifier, and the GitHub Pages landing page (`docs/index.html`) uses the Crown, Sovereign tokens for light and `prefers-color-scheme: dark`, and no gradients or glow. No behavior, CSP, or packaging changes.

## 0.4.1 (2026-12-24)

### Fixed

- Release workflow (`.github/workflows/release.yml`): the "Build the release files" step now runs `npm run package` (`scripts/package-vsix.mjs`) instead of calling `npx vsce package` directly. The direct call failed because vsce refuses to run when both `.vscodeignore` and the `package.json` `"files"` allowlist exist, so the v0.4.0 release stopped in `verify` before `publish-npm`. 0.4.1 ships the zero-telemetry CLI update UX from 0.4.0. The v0.4.0 tag is unchanged.

## 0.3.1 (2026-12-23)

### Fixed

- GitHub Action: the top-level description in `action.yml` is shortened to under 125 characters, because GitHub Marketplace rejected publishing v0.3.0 with "Description must be less than 125 characters." A unit test fails if the description reaches 125 characters again. The v0.3.0 tag is unchanged.

### Added

- The GitHub Pages site now serves `llms.txt` at `/sovereign-mcp-auditor/llms.txt` (a copy of the root `llms.txt`), linked from the page footer. A test fails if the copy drifts from the root file.

- **Grok Build TOML configs in the command-line scan** (`src/tomlSubset.ts`): scan now reads Grok Build's native workspace and user `.grok/config.toml` files (`$GROK_HOME/config.toml` when `GROK_HOME` is set), with servers under `[mcp_servers.<name>]`. The reader has no dependencies and checks the file as TOML 1.0 does; a file that is not valid TOML is named as not read. It refuses input over 64 MiB and values or keys nested more than 100 levels deep, and keeps `__proto__` as an ordinary key. The files are read-only and are not read by the extension. Known gaps: `.grok/config.toml` files in parent folders up to the git root, and fleet `managed_config.toml` files, are not read.
- Release workflow (`.github/workflows/release.yml`) on version tags (v*): runs the full verification including the end-to-end test, publishes to npm with provenance through trusted publishing (OIDC), and attaches the .vsix and npm tarball to the GitHub Release. It needs the repository and workflow registered as a trusted publisher on npmjs.com.
- `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `.github/PULL_REQUEST_TEMPLATE.md` and `llms.txt`.
- **Rate on Marketplace** command in the Command Palette (`Sovereign MCP Auditor: Rate on Marketplace`). It opens the extension's review page in the browser: the VS Code Marketplace reviews section in VS Code, VS Code Insiders and unknown editors, or the Open VSX reviews page in editors that install from Open VSX (VSCodium, Cursor, Windsurf, Positron, Theia, Trae, Kiro), detected from the editor's URI scheme and application name. The one-time notification after the third completed audit now offers **Rate Extension**, **Star on GitHub**, **Send Feedback** and **Don't ask again**. It uses the same stored flag as before, so anyone who already saw or dismissed it is not asked again, and no new notification was added. Trae is detected as Open VSX, but it uses its own extension registry, so there the Open VSX page may not be where a rating is recorded. Rating is never automatic and the extension sends no telemetry.
- **Star on GitHub** command in the Command Palette, which opens the repository in the browser. After the third completed audit (monitoring started with at least one MCP server), the extension shows a one-time, non-blocking notification with **Star on GitHub**, **Send Feedback** (the existing Report a Bug or Request a Feature flow) and **Don't ask again**. It is marked as shown before it appears, so it never appears twice. Opening the repository uses no GitHub sign-in or token, and the prompt makes no network requests.
- Command line: `--help`, `feedback --help` and an interactive `feedback` draft show the repository and feedback links only when run by a person in a terminal. Output is unchanged when piped, in CI, or with `--json` or `--format json|sarif`. No install script was added.

- `check-update [--json]` CLI subcommand: asks the npm registry once whether a newer version is published, and prints the upgrade command when one is. It is manual only: nothing checks for updates on startup or in the background, and every other command stays offline. A package that is not on npm is reported as not published (exit 0); offline, a timeout (5 seconds) or an unusable response exits 2 with a short message and no stack trace.

### Changed
- Package metadata for the next release: the description leads with `MCP security audit`, keywords add `mcp security`, `mcp inspector` and `claude code`, and the Marketplace category `Other` is replaced by `Linters`.
- README: the opening line leads with `MCP security audit for VS Code and Grok Build`, and the `More from Tyler` list gives each sibling repository a one-line description.
- `llms.txt`: adds When to use, When not to use, a quickstart line, CLI flags and exit codes, and sibling packages.

- Grok Build is named instead of Cursor in the CLI help, the README and the GitHub Pages site, because Grok Build reads `.cursor/mcp.json`. The internal source names (`cursor-mcp`, `cursor-global`) are unchanged, but the harness label in JSON and SARIF output, and SARIF partialFingerprints (which include the harness), change from "Cursor" to "Grok Build".
- Marketplace and npm metadata: new description, keywords (vscode, grok build, claude, windsurf), qna link to GitHub issues, capabilities for untrusted and virtual workspaces, CI and license badges, `"type": "commonjs"` and a git+https repository URL (the publint suggestions).
- README: install line names VS Code 1.85+ or a compatible editor such as Grok Build, VSCodium or Windsurf; the stale "once the package is on npm" sentence is gone; npm, CI and license badges; a "More from Tyler" footer. Em dashes removed.
- GitHub Pages: "VS Code + Grok Build" badge, updated descriptions, title separator, and install links to the VS Code Marketplace, Open VSX and npm.
- Every GitHub Action is pinned to a full commit SHA with a version comment.
- CONTRIBUTING documents the CI policy: Ubuntu and Windows are required, macOS is non-blocking.
- Unit tests for the extension's config reader and read-only document tabs.

### Fixed

- Feedback redaction: the home directory's trailing `/` and `\` characters are now trimmed by a linear scan instead of a `/[\\/]+$/` replace, which CodeQL flagged as polynomial (`js/polynomial-redos`). Results are unchanged.
- Traffic Inspector panel: the Server Health rows are built with DOM nodes and `textContent` instead of an `innerHTML` markup string, which clears the CodeQL `js/xss` alert. The rendered rows are unchanged.
- Tests: the panel script-tag check matches `<SCRIPT` in any letter case (`js/bad-tag-filter`).

## 0.3.0 (2026-12-22)

### Added

- **Persistent local JSONL audit trail** (`src/auditLog.ts`, `src/auditLogReader.ts`, `src/auditLogCli.ts`): records every completed proxied MCP call and notification to a local append-only JSONL file with ISO-8601 UTC timestamp, server, JSON-RPC method, extracted `tools/call` tool name, status, latency, top-level argument key names (never values), redacted error summaries, and security warning flags (`credential-in-arguments:*`, `tool-definition-changed`, `control-chars-sanitized`). Includes size-based rotation and retention, symlink/traversal refusal, fail-open error handling, VS Code commands (**Open Audit Log** and **Export Audit Trail** in JSONL, CSV, JSON, or incident timeline table), and a read-only CLI subcommand `sovereign-mcp-auditor audit-log <path> [--server] [--tool] [--method] [--status] [--since] [--until] [--warnings-only] [--limit] [--format table|json|jsonl|csv]`.

### Changed

- **Feedback flow polish**: the VS Code **Report a Bug or Request a Feature** bug flow now prompts for expected behavior and requires reproduction steps to match `bug_report.yml`; the CLI `feedback` command populates the required `editor` field with `CLI (standalone)` by default (overridable via `--editor`); help text, README, and issue templates now reference `sovereign-mcp-auditor feedback`.

## 0.2.0 (2026-12-22)

Makes the command-line scan usable from CI and installable from npm: SARIF output, a GitHub Action, a `--fail-on` threshold and a clean npm tarball. 0.2.0 is the first release of the command-line scanner on npm.

### Added
- `--format sarif` prints a SARIF 2.1.0 log (`src/sarif.ts`) for GitHub code scanning and other viewers: one rule per finding category, one result per finding, `error`/`warning`/`note` levels with GitHub's `security-severity` score, locations relative to the workspace, line-independent fingerprints, and unreadable config files as run warnings. Text from configs and scanned files shows hidden characters as visible markers, and a file outside the scan folder is never named by path. The output validates against the official SARIF 2.1.0 schema (a test checks it against a vendored copy).
- `--sarif-root <dir>`: the folder SARIF paths are relative to, for scanning a sub-folder of a repository.
- `--fail-on critical|high|medium|none`: the risk level at which `scan` exits 1. The default, `high`, is the old behaviour.
- `--format text|json|sarif`; `--json` still works and means `--format json`.
- `action.yml`: a composite GitHub Action that scans, writes the SARIF file, uploads it with `github/codeql-action/upload-sarif` and fails the job at `fail-on`. CI runs it on Linux, Windows and macOS against a tarball packed from the same commit.
- An npm tarball that holds only the command-line scanner: `.npmignore`, a `prepack` compile step, and `npm run check:npm`, which packs the tarball, checks its file list and manifest (no sources, tests or maps; no runtime dependencies; a clean shebang), installs it into an empty project and runs the installed command. Before, `npm pack` produced a 532-file, 1.2 MB tarball with sources and tests and without the compiled CLI, because `out/` is in `.gitignore`. Now it is 59 files and about 140 kB.
- README: a 10-second quickstart, SARIF and GitHub Action documentation, and a comparison with snyk/agent-scan, cisco-ai-defense/mcp-scanner and Tencent/AI-Infra-Guard, limited to what their READMEs state.

### Known limits
- The action's upload step (GitHub's own `upload-sarif`) is not exercised by this repository's CI.

## 0.1.8 (2026-12-21)

This release removes false positives from three static-analysis rules and publishes the 30-server audit that found them. Reading the source lines behind the first scan of 30 popular public MCP servers turned up 23 false positives, and these rules no longer raise them.

Install from the `.vsix` attached to the GitHub Release, or build it from a clone (see README). Nothing is published to npm.

### Fixed
- `privilege-escalation`: code-level privilege APIs are now checked separately from command-execution contexts, so `sudo apt install` in a docstring or an error hint no longer reports a critical finding. Real `sudo`, `su`, `pkexec`, `chmod +s` and `setuid` in execution contexts are still reported. (13 false positives in the audit, all in one server.)
- `hardcoded-credential`: values are now checked for entropy and shape (`src/valueEntropy.ts`), so environment variable names, HTTP header names, error codes and command-line flags are no longer reported as credentials. More token formats are recognised (`phc_`, `AIza`, `sk_live_`, `github_pat_`), and a bug in matching the boundary of a PEM private key block is fixed. (6 false positives in the audit.)
- `dynamic-code`: string bodies are blanked in a single pass (`src/sourceStripper.ts`) while `${...}` in JavaScript and `{...}` in Python f-strings stay scannable, so the word `eval` or `exec` inside a string literal no longer reports. A bare Python `compile()` call is now detected. (4 false positives in the audit.)
- Known limit, pinned in tests: a keyword split across a string concatenation (`"su" + "do"`) and a computed lookup such as `globalThis[k]` can still evade these rules, as with any static pattern matching.

### Added
- The 30-server audit: [report](docs/audits/2026-12-21-30-server-scan/report.md), the raw `results.json` and the scripts to reproduce it (`docs/audits/2026-12-21-30-server-scan/`). Third-party key values are redacted in the data. Across the 30 servers, production-code findings fell from 78 critical / 162 high to 65 critical / 159 high after the fixes above.
- VS Code Marketplace and Open VSX badges and a link to the audit report in the README.

## 0.1.7 (2026-12-20)

This release adds a demo GIF and a shorter install quickstart to the README, fixes egress monitoring on slow Windows machines, updates development tooling, and prepares the package listing for the VS Code Marketplace and Open VSX.

Install from the `.vsix` attached to the GitHub Release, or build it from a clone (see README). Nothing is published to npm.

### Added
- A demo GIF in the README (`docs/demo.gif`) showing the live call log, a tool-definition change warning and a source scan report, plus a shorter install quickstart. The GIF is linked by its absolute GitHub URL so it also renders on the VS Code Marketplace and Open VSX listings.
- `galleryBanner` in `package.json` for the Marketplace listing header.
- **Report a Bug or Request a Feature**, a command in the Command Palette and `node out/cli.js feedback` in the terminal. It drafts a bug report or feature request with the extension, editor, Node.js and operating system versions attached and home paths, keys, tokens, e-mail addresses and environment values removed, shows it, and opens a pre-filled GitHub issue for the user to review and submit. It sends nothing itself and attaches no MCP traffic. The issue forms gained a link to it, an optional Node.js field on bug reports and an optional version field on feature requests.

### Fixed
- The proxy crashed when the AI tool hung up. Closing the AI tool's end of the proxy's output made the next write fail with EPIPE, which nothing handled, so the proxy died with exit code 1 and an "Unhandled 'error' event" trace. It now treats that as the end of the session: it stops forwarding, ends the server's input as if the AI tool had closed it, stops the server with SIGTERM if it is still running 5 seconds later (SIGKILL 5 seconds after that), and exits with the server's code (`src/proxyExit.js`). A closed stderr no longer crashes it either.
- The proxy crashed when the server exited while the AI tool was still sending. The next write to the server's closed input failed with EPIPE, which nothing handled, so the proxy died with exit code 1 and an "Unhandled 'error' event" trace instead of passing on the server's code. Writes to a server that has stopped reading are now dropped, and the proxy exits with the server's code (`serverInputWriter` in `src/proxyExit.js`). Found by the end-to-end play test: a server exiting with code 3 under a stream of 1 MB requests crashed the proxy in 5 of 5 runs. Present since 0.1.0.
- Enable Monitoring did nothing after it had once found no server in scope. With no MCP config in scope it waits in passive mode, but it then ignored every later Enable Monitoring, and the offer to enable monitoring when a `.cursor/mcp.json` or `.vscode/mcp.json` appears was never shown. A config added afterwards was not monitored until monitoring was disabled and enabled again. Enable Monitoring now picks up configs added since, and the offer is shown and works. The end-to-end test covers it.
- Stopping the proxy left the server running. An AI tool stops a server by signalling the process it launched, which is the proxy; the proxy died and the real server carried on with nobody attached (a server that ignores the end of its input ran until killed by hand). SIGTERM, SIGINT and SIGHUP are now passed on to the server, with SIGKILL if it is still running 5 seconds later, and the proxy exits with the server's own code once it has gone: 128 + the signal number when the signal killed it, or whatever code a server that handles the signal exits with. Windows has no termination signals to pass on.
- Egress monitoring missed a server's child processes on a slow Windows machine. Reading the process table (PowerShell `Get-CimInstance Win32_Process`) was killed after 5 seconds, and PowerShell's cold start plus loading the WMI provider can take longer than that on a fresh or busy machine. The monitor then silently fell back to matching only the server's own process, so connections from `npx`-started grandchildren went unflagged for that poll. The Windows read now has 30 seconds (still bounded, and polls never overlap); `ps` on macOS keeps 5 seconds (`PROCESS_LIST_TIMEOUT_MS` in `src/processTree.ts`). This also fixes the intermittent `processTree.test.ts` failure on the Windows CI legs.

### Changed
- Development dependencies updated: `@types/node` 22.20.8, `@vscode/test-electron` 4.0, `eslint` 10.17, `playwright-core` 1.66, `typescript-eslint` 8.76 and `vite` 8.4.4. Nothing that ships in the `.vsix` changed.
- Tests: the proxy process tests no longer silence every error on the log socket. A connection reset from a killed proxy (ECONNRESET, errno -4077 on Windows, or EPIPE) is tolerated while teardown is closing, after it has finished, or once the proxy has exited on its own (on Windows the reset can be reported late, which failed the Windows CI legs); any other error, and a reset while the proxy is still running, fails the test, and teardown now waits for every proxy, socket and listener to close. This is the stricter handling The Infinite OS's copy of the auditor already used. No change to the extension.

## 0.1.6 (2026-12-06)

This release stops the auditor's proxy from cutting off a server's last output, and reports a server killed by a signal as 128 + the signal number instead of 0. Development tooling also moves to ESLint 10, vitest 5 and vite 8, which raises the Node version needed to build from a clone to 22.13. The extension itself still runs on VS Code's own Node.

Install from the `.vsix` attached to the GitHub Release, or build it from a clone (see README). Nothing is published to the VS Code Marketplace, Open VSX or npm.

### Fixed
- The proxy could cut off a server's last output. It exited as soon as the server process did, but the server's final bytes could still be unread in the pipe, or read and still queued on the way to the AI tool. In a local Linux test with a 4 MB reply written just before exit, 95 to 100 of 100 concurrent runs lost data. The proxy now waits until the server's stdout and stderr have closed and its own output has been flushed (`src/proxyExit.js`). That wait is capped at 5 seconds after the server exits, so a grandchild that keeps the pipe open, or an AI tool that stops reading, cannot keep it alive.
- A server killed by a signal made the proxy exit with 0, which reads as success. It now exits with 128 + the signal number, as a shell reports it. A normal exit code is passed through unchanged, as before.

### Changed
- Development tooling: ESLint 10 (with `@eslint/js` 10 and `globals` 17) and vitest 5, with `vite` 8 as a direct development dependency (so the version under test is chosen here, not by vitest). ESLint 10 requires Node.js 22.13, so building from a clone now needs Node 22.13 or newer (it was 22.12). Node 22.12 still builds, with engine warnings. The extension itself runs on VS Code's own Node and is not affected. (The libraries' 22.22.2 development floor comes from `eslint-plugin-jsdoc` 65, which this repository does not use.)
- `src/jsonRpcFraming.js`: removed an assignment that was always overwritten, which ESLint 10's `no-useless-assignment` reports. No change in behaviour.
- Tests: the proxy test for a message nested too deeply to log could fail on macOS, because it checked the forwarded output as soon as the log messages arrived, and the two travel on separate channels. It now waits for each on its own event, using a new `readUntil` helper in `src/testSupport.ts` (no polling loop or timer), and checks the forwarded output byte for byte. No change to the extension.

## 0.1.5 (2026-12-06)

This release adds the command-line scan and five more harnesses, and hardens the static analyzer after a launch-readiness review. That review found that a crafted server file could stall the scan for minutes and freeze the editor, and that a few common ways of hiding `child_process` scanned as clean. Both are fixed below. The README's *Limits* section lists what a pattern scan still cannot see. The ReDoS checks follow the OWASP guidance on regular-expression denial of service, and the Windows argument quoting follows `cross-spawn`. Thanks to the people behind the prior work credited in the README.

Install from the `.vsix` attached to the GitHub Release, or build it from a clone (see README). Nothing is published to the VS Code Marketplace, Open VSX or npm.

### Added
- **Command-line scan.** `node out/cli.js scan [--workspace <dir>] [--json] [--no-global]` (from a clone, after `npm ci && npm run build`; `npm run scan` and a `bin` entry for `npm link` too) runs the extension's static analysis over every discovered MCP config with plain Node and no VS Code. It is read-only, prints text or JSON, and exits 0 (nothing critical or high), 1 (critical or high finding), 2 (usage error) or 3 (some config files could not be read). It never prints environment values, arguments, headers or URL credentials and queries, redacts hardcoded-credential snippets, shows hidden characters in names as visible markers, and does not follow a workspace config to sources or files outside the workspace. Nothing is published to npm.
- **More harnesses, read only (CLI).** The scan also reads Claude Code (`.mcp.json`; user and local scope in `~/.claude.json`, following `CLAUDE_CONFIG_DIR`; `managed-mcp.json` and `managedMcpServers` in `managed-settings.json`), Windsurf (`~/.codeium/<channel>/mcp_config.json`, including `serverUrl`), Devin (`.devin/mcp_config.json`, `.devin/mcp_config.local.json`, the user `mcp_config.json`), OpenClaw (`openclaw.json` `mcp.servers`, JSON5, following `OPENCLAW_CONFIG_PATH`, `OPENCLAW_STATE_DIR` and `OPENCLAW_HOME`) and Hermes Agent (`config.yaml` `mcp_servers`, following `HERMES_HOME`). Locations come from each tool's documentation, linked in the README. Transports are read from `type` or `transport`, including `streamable-http`. The extension's Enable Monitoring still reads, rewrites and scans only the Cursor, VS Code and Claude Desktop files.
- **Hiding techniques in static analysis.** A module name that is not a plain string (built by concatenation, read from a variable, decoded, written with escapes, or loaded through an aliased `require` or Node's module loader), a method or global name built from strings at runtime (`cp["ex" + "ec"]`), and decoding (base64, hex, `String.fromCharCode`; `getattr`, `importlib` and `base64` in Python) are now reported. Each is medium on its own; two of them within ten lines of each other, or a computed module next to an `exec`/`spawn` call, are high. `require("child" + "_process")` with `cp["ex" + "ec"]` and a base64-encoded `child_process` both used to scan as clean. The README lists what still gets past a pattern scan.
- **Static analysis runs in a worker thread** with a 30 s deadline and a 512 MB heap per server, and a 3 s budget per file. A scan that runs past its deadline is stopped and the server shown as not scanned, with the reason; a file that runs out of its budget is reported as partly scanned. The editor and the CLI stay responsive whatever the source holds.
- ReDoS tests: every static-analysis rule, and every other entry point that runs regular expressions over text from a server, a config or a web page, is timed in a worker on 50,000-character hostile inputs and must finish within a budget.
- `CONTRIBUTING.md`, `.gitattributes` and a Dependabot configuration (weekly update pull requests for npm and GitHub Actions; nothing merges automatically).
- A dependency-free JSON5 reader and a reader for the plain YAML subset Hermes documents. A Hermes `mcp_servers` section that uses anchors, aliases, tags, block scalars or values that run over several lines is reported as not read rather than guessed at, and an OpenClaw server list moved out with `$include` is reported, not followed.

### Fixed
- **Static analysis could freeze the editor.** The SQL rule backtracked on `SELECT` followed by many blanks: 10,000 spaces took 206 s, and a 5 KB file took the CLI 23.7 s. The scan ran on the extension host's only thread, so the editor hung for as long. The rule is now linear (2 MB of spaces: under 0.1 s), and the scan no longer runs on that thread.
- The hardcoded-credential rule was quadratic on a long identifier made of keywords (`tokentoken…`: 3.8 s for 160 KB). The name around the keyword is now bounded.
- Duplicate findings were removed with a linear search per match, which was quadratic on a file with thousands of matches. At most 25 findings per rule per file are kept.
- Windows argument quoting for `.cmd` launchers was quadratic on long runs of backslashes (50,000 took 1.6 s). It is now one pass, with a test that it quotes exactly as before.
- A file comment in `src/argumentScan.ts` that shows a private-key header no longer trips secret scanners (`guardrails:allow`).
- A JSON config file nested thousands of levels deep was skipped with a bare "Maximum call stack size exceeded" error. The JSONC, JSON5 and YAML readers now stop at 1,000 levels of nesting with a syntax error that gives the line and column. (Plain JSON is read with `JSON.parse`, which has no such problem.)
- A server named `__proto__` was dropped from the parsed config, so it was never wrapped or scanned. Keys are now always kept as ordinary properties.

### Changed
- **Node.js 22.12 or newer** (`engines.node`) to build, test and package. CI runs Node 22 and 24 on Linux, Windows and macOS, and `npm audit` on the full dependency tree. The packaging tool `@vscode/vsce` is pinned as a development dependency (4.1.1, with `minimatch` raised to a fixed release), so `npm run package` no longer downloads whatever version is newest.
- The Traffic Inspector's HTML, CSS and script moved out of a template string into `media/panel/`, where they are linted. The page's Content-Security-Policy no longer allows inline styles, and the script loads with a nonce.
- Lint now covers `media/`, `scripts/` and `test/` as well as `src/`.
- `sovereign-mcp-auditor` with no command is a usage error (exit 2, usage on stderr), like any other bad command line. `-h` still shows help.
- The CLI docs use `npm run -s scan -- --json` (or `node out/cli.js`), because npm's banner otherwise comes before the JSON.
- Softer wording in the package description and on the docs site.
- A workspace MCP config file that is a link to a file outside the workspace is no longer read or rewritten. A config that is not a regular file, or is over 64 MiB, is skipped and named in the warning.
- Plain-JSON config files are parsed with `JSON.parse` first, which is faster and uses far less memory on large files. Files with comments or trailing commas still go through the JSONC reader.
- Install and support docs no longer point at the VS Code Marketplace. The extension is installed from this repository: clone, `npm ci`, `npm run package`, then `code --install-extension` (or **Extensions: Install from VSIX…**). GitHub Releases carry the `.vsix` built by CI, starting with this one.

## 0.1.4 (2026-12-05)

### Added
- **Tool definition pins (rug-pull check).** The first complete `tools/list` answer from each server is remembered. A later listing that differs warns you, names the tools and fields that changed, and offers a read-only side-by-side diff and an **Accept** button. The whole definition is compared (descriptions, nested schemas, annotations, `_meta`), and the server's launch command is part of the pin, stored as a hash. Warnings only; nothing is blocked. The approach follows Invariant Labs' mcp-scan, the OWASP MCP Security Cheat Sheet and mcplock (credited in the README).
- **Sovereign MCP Auditor: Forget Accepted Tool Definitions** command.
- **Definition lint.** Each complete tool listing is read, whole definition included (nested parameter descriptions, enums, defaults, parameter names), for hidden characters (Unicode tags, bidi controls, zero-width, ANSI escapes, mixed-script words), instruction-like text (`<IMPORTANT>` tags, "don't tell the user", "ignore previous instructions", sensitive file paths, HTML comments, base64 that decodes to these, and instructions split across fields), and cross-server shadowing (a tool whose text names another server's tool). New warnings are announced once per window. This is linting, not an injection detector: paraphrase and other languages are not caught. Prior work by Invariant Labs, CyberArk, Trail of Bits, Trojan Source and Johann Rehberger is credited in the README.
- **Sovereign MCP Auditor: Show Tool Definitions (Reveal Hidden Characters)** command: a plain-text report of every server's definitions and lint findings, with hidden characters shown as visible markers.
- **MCP Apps (ui:// resources).** Tools with a UI are labelled (including app-only tools that the model can't see). Each `ui://` bundle the editor loads is read as text, never rendered. It gets a plain-text summary: size, SHA-256, scripts, frames, forms, external origins, and the declared `_meta.ui.csp` and permissions. Origins the bundle uses but its server didn't declare raise a warning, as do exfiltration-shaped code (beacons, `postMessage` to `*`, off-site forms, redirects), hidden text, and bundles that change mid-session. Inspector rows for `ui://` reads are marked ▣. Follows the MCP Apps extension (SEP-1865) and MCP-UI.
- **Sovereign MCP Auditor: Show MCP App UI Resources** command.
- **Credentials in tool arguments.** Every `tools/call` is checked for credentials in its arguments: private keys, AWS, GitHub, GitLab, Slack, npm, Google and AI-provider keys, JSON Web Tokens, URLs with a password, values under keys such as `password` or `api_key`, and pasted MCP configs. The warning shows where the credential sits and a redacted hint, never the credential. Each kind is reported once per server and tool per window. Warnings only; nothing is blocked. The approach follows Invariant Labs' mcp-scan proxy and Invariant Gateway, with token formats from gitleaks and GitHub secret scanning (credited in the README).

### Fixed
- **A server request could hide the real response.** Each side of an MCP connection numbers its own requests, so a server's own request (`sampling/createMessage`, `elicitation/create`, `roots/list`) often has the same id as a request the client is waiting on. The proxy took any server message with an id as the response, so it logged the server's request as the answer and dropped the real response. Requests are now paired with responses separately for each direction, and `1` and `"1"` count as different ids, as JSON-RPC says.
- Server-to-client requests and notifications (including `notifications/tools/list_changed`) and the client's answers to server requests were not logged at all. They are now logged as their own rows, marked ↩, and left out of server health figures.
- Large messages were slow and memory-hungry to log. The proxy joined its buffer once per incoming chunk, so a 20 MB response arriving in 64 KB pieces was copied hundreds of times. The extension rescanned its whole socket buffer per chunk, and decoded chunks separately, which could garble a character split between two chunks. Both now join each message once and decode only complete messages. In a local run, two 20 MB responses took about 1.3 s and 270 MB peak proxy memory, down from 5.7 s and 580 MB.
- The proxy sent every message's raw text alongside its parsed form, which doubled the size of large messages on the socket. Raw text, used only as a display fallback, is now cut at 64 KB.
- An error inside the proxy's logging could crash the proxy and take the MCP connection with it. Logging now switches itself off for that direction, says so on stderr, and forwarding carries on. A message nested too deeply to serialize (a server can send one on purpose) is logged with a note in place of its payload, so it cannot switch logging off for the messages after it.

### Changed
- Unanswered requests are forgotten after 10,000 newer ones from the same side, or right away when a `notifications/cancelled` arrives, so a server that never answers cannot grow the proxy's memory without limit. If the editor stops reading, log messages are dropped once 16 MB are waiting, rather than buffered without limit.
- JSON-RPC batches (arrays) are logged message by message.

## 0.1.3

### Fixed
- The egress monitor only watched the process the proxy started. For `npx`/`uvx` launchers that is a wrapper, so a real server's connections were never seen. It now also watches every descendant of that process, read from `/proc` on Linux, `ps` on macOS and `Win32_Process` on Windows, and says when a connection came from a child process.
- The egress monitor ran `ss`/`lsof`/`netstat` synchronously every 5 seconds, which could block the extension host for up to 3 seconds each time. Listings now run asynchronously and never overlap.
- Static analysis reported false positives:
  - `regex.exec(...)` was reported as shell execution.
  - The English word "drop" was reported as SQL.
  - Every URL, including documentation links in comments, was reported as a high-risk network call.
  - The words "api key" were reported as a credential.

  Comments are now skipped. Shell execution counts only in files that load `child_process`, or through each language's own process API. SQL must be an upper-case statement. A URL in a string is noted as information only. A credential finding needs a key-like name assigned a long literal, or a known token format.
- Static analysis scanned the server's last argument (for example `3000` in `node server.js --port 3000`). It now picks the script argument, skips option values, and resolves relative paths against the entry's `cwd` or the workspace.
- A server whose source could not be read was reported as "low" risk. It is now "not scanned", with the reason. Files that could not be read are counted in the summary.
- The proxy received the server's arguments as one JSON string. Editors substitute variables such as `${workspaceFolder}` inside it, and a Windows path in the value (`C:\new`) broke the JSON. Arguments now follow `--` unchanged. Entries written by 0.1.x are still read and restored.
- Windows: a server whose command is a `.cmd` or `.bat` launcher (`npx`, `npm`, `pnpm`, ...) failed to start through the proxy, because Node cannot run those without a shell. They now run through `cmd.exe` with every argument quoted and escaped; `.exe` commands found on `PATH` run directly.
- Config files with comments or trailing commas (VS Code's `settings.json` and `mcp.json` allow both) were skipped silently. They are now read as JSONC, and enabling edits only the server entries it wraps, so comments and formatting elsewhere are kept. Files that cannot be parsed are named in a warning instead of being skipped silently.
- Enabling regenerated each config file from parsed JSON, which reformatted it. Only the wrapped server entries change now, and a file that changed on disk after it was read is not written.
- Windows: the extension listened for proxy traffic on a Unix socket path, which Windows does not support. It now uses a named pipe there. Socket and pipe names include a random suffix, so two windows never share one.

### Added
- Crash recovery: if a window ends without restoring (a crash, a killed process), the next window to start restores that window's files from its journal and says which ones.
- VS Code's own MCP config files are read: the workspace's `.vscode/mcp.json` and the user-level `mcp.json` (under `servers`, honouring `type: "stdio" | "http" | "sse"`), plus `mcp: { servers }` nested in `settings.json`. Cursor's global `~/.cursor/mcp.json` is read too. Each is backed up and restored like the other files.
- The user-level files are found from the editor the auditor runs in, so VS Code Insiders, Cursor and portable installs read their own.
- CI runs typecheck, lint, unit tests, the package check and the end-to-end test on Windows and macOS as well as Linux.

### Changed
- **Enable Monitoring rewrites only the open workspace's config files by default.** User-level files (the editor's user `mcp.json` and `settings.json`, `~/.cursor/mcp.json`, Claude Desktop) are rewritten only with `configScope: "workspaceAndGlobal"`. Before, enabling in any workspace silently rewrote all of them.
- Enabling lists every file it will rewrite (and every global file it will not) and asks first (`confirmBeforeRewrite`). Both settings can only be set in user settings.
- Enabling no longer writes `sovereign-mcp-auditor.enabled` into the workspace's `.vscode/settings.json`, which created that file in repositories that had none. Whether monitoring was on is remembered per workspace in VS Code's storage.
- Restoring puts back only the files this window rewrote, from a journal. Before, it restored the newest backup of every file ever backed up, which could overwrite a config edited since in another workspace, or one another window was monitoring. A file edited while monitoring was on is unwrapped in place instead of being overwritten, so the edit is kept.
- Only the user `settings.json` of the editor the auditor runs in is read. Earlier versions read VS Code's or Cursor's, whichever was found first, so running in one editor could rewrite the other's settings.

## 0.1.2

### Fixed
- **The proxy corrupted large responses containing non-ASCII text.** It decoded each pipe chunk on its own, so a character split between chunks became two replacement characters in what the AI tool received. A 300 KB response with mixed scripts arrived with 19 corrupted characters. The proxy now forwards every chunk byte for byte and only observes a copy for logging.
- Lines a server prints that are not JSON are forwarded instead of dropped, and Content-Length framed messages keep their headers.
- The sidebar view was blank when opened after calls had been logged, and showed nothing between enabling monitoring and the first call. Both inspectors now load the current state when they open, and say which servers are monitored while waiting for traffic.
- An inspector tab restored after a window reload did not respond to its buttons or receive new traffic.
- The editor-tab inspector's server health no longer stops updating after it opens.
- Static analysis results were sent to the inspector but never shown. They now appear in a Static Analysis section.

### Added
- `npm run test:e2e`: installs the packaged `.vsix` into a fresh VS Code and checks enabling, proxying, the rendered inspector and restoring, with screenshots.
- README: install-from-source steps, and limits found in testing (config files not read yet, `node` on `PATH`, Windows shims).

## 0.1.1

### Fixed
- **Monitoring could never start from the published package.** The packaged extension did not include the proxy script, yet the rewritten configs pointed at it, so every proxied server failed to launch. The proxy now ships, and the extension refuses to rewrite any config when the script is missing.
- **Disable Monitoring only restored Cursor.** VS Code and Claude Desktop configs were never put back. Each backup now records where it came from and every source is restored. If backups are missing, proxy entries are unwrapped in place.
- Enabling twice no longer stacks proxy layers or overwrites the saved original with an already-rewritten file.
- A config that is not valid JSON no longer throws; it is skipped.
- The egress monitor watched the proxy's process id instead of the server's. The proxy now reports the server's id when it starts.
- Traffic from the proxy is validated before use instead of being cast.
- Values from MCP traffic are HTML-escaped in the inspector (server names, methods and ids were not).
- The "slow call" threshold in the inspector now follows `slowCallThresholdMs`.
- Config backups are kept in the extension's storage folder instead of inside the workspace, so copies of your MCP config (which can hold `env` values) never land in a repository.

### Removed
- The license-key and trial gate from 0.1.0. The extension is free and open source (MIT); every feature is on and no key is needed.
- The `maxTrafficEntries` setting, which did nothing. The log keeps the most recent 500 calls.
- Claims the code did not support (a panel toggle for disabling, error notifications, "<1 ms" overhead).

### Added
- Packaging check (`npm run check:package`) that fails when the proxy is missing or a forbidden file would ship.
- Unit and integration tests (`npm test`), ESLint (`npm run lint`).
- MIT license (Infinite Systems LLC).

## 0.1.0
- Initial release.

## [0.4.0] - 2026-12-24

### Added

- Zero-telemetry CLI update UX:
  - Offline build-age hint (`TOOL_RELEASE_DATE = "2026-12-24"`): emits one neutral stderr line pointing to `check-update` on interactive TTYs once a build is more than 90 days old; silent in CI, non-TTY pipes, `--json`, `--format json`, `--format=json`, `--quiet`, or with `NO_UPDATE_NOTIFIER`, with zero network calls, background watchers, or state files.
  - Explicit opt-in `update` and `check-update --apply` commands (with `--dry-run` and `--json`): detects global npm/pnpm/yarn/bun installs and upgrades via direct argument list (no shell), while leaving local `node_modules`, `npx` caches, and source checkouts untouched and printing the exact upgrade command instead.

