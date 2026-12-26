# Sovereign MCP Auditor

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version-short/TylerTolbert.sovereign-mcp-auditor.svg)](https://marketplace.visualstudio.com/items?itemName=TylerTolbert.sovereign-mcp-auditor) [![Open VSX](https://img.shields.io/open-vsx/v/TylerTolbert/sovereign-mcp-auditor?label=Open%20VSX)](https://open-vsx.org/extension/TylerTolbert/sovereign-mcp-auditor) [![npm](https://img.shields.io/npm/v/sovereign-mcp-auditor)](https://www.npmjs.com/package/sovereign-mcp-auditor) [![CI](https://github.com/ShatteredSovereign/sovereign-mcp-auditor/actions/workflows/ci.yml/badge.svg)](https://github.com/ShatteredSovereign/sovereign-mcp-auditor/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/ShatteredSovereign/sovereign-mcp-auditor)](LICENSE)

**MCP security audit for VS Code and Grok Build.** See what your AI tools are doing with MCP.

Built by Tyler Tolbert · Infinite Systems LLC

A traffic inspector for [Model Context Protocol](https://modelcontextprotocol.io) servers. It logs every call between your AI tool and each MCP server it launches, shows latency and errors per server, and can scan server source code and watch for unexpected network connections. Traffic monitoring works with Grok Build (through its `.cursor/mcp.json` files), VS Code (including GitHub Copilot's MCP servers, which live in VS Code's config) and Claude Desktop. A read-only [command-line scan](#command-line-scan) also reads Grok Build's native `.grok/config.toml` files and the MCP configs of Claude Code, Windsurf, Devin, OpenClaw and Hermes Agent, and statically scans their servers. See [Supported harnesses](#supported-harnesses).

**Free and open source (MIT).**

**Audit report:** [We scanned 30 popular public MCP servers with this scanner](docs/audits/2026-12-21-30-server-scan/report.md) (Dec 21, 2026).
The report, the raw `results.json` and the scripts to reproduce it are in [docs/audits/2026-12-21-30-server-scan](docs/audits/2026-12-21-30-server-scan).

![Sovereign MCP Auditor demo: a live MCP call log with latency and error badges per server, a tool-definition change warning with a side-by-side diff showing an injected instruction, and a source scan report flagging shell execution and an outbound network call](https://raw.githubusercontent.com/ShatteredSovereign/sovereign-mcp-auditor/main/docs/demo.gif)

*The calls in this demo are scripted sample traffic fed to the real inspector panel. The scan report is the analyzer's actual output for a small sample server with a shell call and an outbound request.*

## Quickstart: scan your MCP servers in 10 seconds

```sh
npx sovereign-mcp-auditor scan
```

Run it in a project folder. It reads the MCP configs of Grok Build, VS Code, Claude Desktop, Claude Code, Windsurf, Devin, OpenClaw and Hermes Agent in that folder and in your home folder, statically scans the source of each local server it finds, and prints one entry per server. It is **read-only**: it writes no file, starts no server and sends nothing anywhere. It needs Node.js 22.13 or newer and has no other dependency.

```text
Servers (3):
  [CRITICAL] runs-commands  (Claude Code, stdio)
      runs: node  → scanned ./runs-commands.js
      Scanned 1 file(s). Found 1 critical, 1 high risk(s).
      - critical shell-execution runs-commands.js:3  exec(process.argv[2]);
      - high shell-execution runs-commands.js:2  const { exec } = require("child_process");
  [not scanned] remote-docs  (Claude Code, http)
      Not scanned: a remote (http) server has no local source.

Summary: 3 server(s): 1 critical, 0 high, 0 medium, 0 clean, 2 not scanned.
```

*Abridged output for the scanner's own test fixture (`test/fixtures/cli-workspace`).* The exit code is what CI keys on:

| Exit code | Meaning |
| --- | --- |
| 0 | Nothing at or above `--fail-on` (default: nothing critical or high) |
| 1 | A finding at or above `--fail-on` |
| 2 | Bad command line, or the scan could not run |
| 3 | Nothing at or above `--fail-on`, but some config files could not be read |

For GitHub code scanning and other tools, `--format sarif` prints SARIF 2.1.0, and the repository is also a [GitHub Action](#sarif-output-and-the-github-action).

## Install

You need VS Code 1.85+ or a compatible editor such as Grok Build, VSCodium or Windsurf. Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=TylerTolbert.sovereign-mcp-auditor), from [Open VSX](https://open-vsx.org/extension/TylerTolbert/sovereign-mcp-auditor), or from the `.vsix` on GitHub Releases. Each [GitHub Release](https://github.com/ShatteredSovereign/sovereign-mcp-auditor/releases) has the `.vsix` that CI built for that tag.

### Option 1: install the latest release

Download the `.vsix` with the [GitHub CLI](https://cli.github.com) (or with `curl`, replacing `0.4.1` with the version on the Releases page):

```sh
gh release download --repo ShatteredSovereign/sovereign-mcp-auditor --pattern '*.vsix'
# or, without gh:
curl -LO https://github.com/ShatteredSovereign/sovereign-mcp-auditor/releases/download/v0.4.1/sovereign-mcp-auditor-0.4.1.vsix
```

Install it from the same folder:

```sh
# Grok Build
cursor --install-extension sovereign-mcp-auditor-0.4.1.vsix

# VS Code
code --install-extension sovereign-mcp-auditor-0.4.1.vsix
```

Use the real file name if the release is newer. If the `cursor` or `code` command is not found, run **Extensions: Install from VSIX…** from the Command Palette and pick the file, or use the **Shell Command: Install … command in PATH** entry to add the command. The `cursor` command is the Grok Build editor CLI; the file path `.cursor/mcp.json` is unchanged.

### Option 2: build it from source

You need git and [Node.js](https://nodejs.org) 22.13 or newer (the lint, test and packaging tools need it; CI runs Node 22 and 24). `npm ci` installs the pinned packaging tool (`@vscode/vsce`), so nothing is downloaded at packaging time.

```sh
git clone https://github.com/ShatteredSovereign/sovereign-mcp-auditor.git
cd sovereign-mcp-auditor
npm ci
npm run package
cursor --install-extension sovereign-mcp-auditor-*.vsix   # Grok Build; or: code --install-extension ...
```

`npm run package` compiles the extension and writes `sovereign-mcp-auditor-<version>.vsix` in the folder. The version is the one in `package.json` (currently 0.4.1).

### Turn it on

1. Run **Sovereign MCP Auditor: Enable Monitoring** from the Command Palette, or open the MCP Auditor view in the activity bar and click **Enable Monitoring**. It lists each config file it will rewrite and asks first.
2. Restart the MCP servers (or your AI tool) so they relaunch through the auditor. Calls appear in the view as they happen; **Sovereign MCP Auditor: Open Traffic Inspector** opens the same view in an editor tab.
3. To undo it, run **Sovereign MCP Auditor: Disable Monitoring (Restore Config)**.

## Command-line scan

`sovereign-mcp-auditor scan` finds the MCP configs of every [supported harness](#supported-harnesses) on your machine and runs the same static analysis as the extension over each local server's source. It needs only Node.js (no VS Code) and is **read-only**: it never writes a file. `npx sovereign-mcp-auditor scan` runs it from [npm](https://www.npmjs.com/package/sovereign-mcp-auditor) (see the [quickstart](#quickstart-scan-your-mcp-servers-in-10-seconds)). To run it from a clone instead:

```sh
git clone https://github.com/ShatteredSovereign/sovereign-mcp-auditor.git
cd sovereign-mcp-auditor
npm ci && npm run build
node out/cli.js scan                              # this folder as the workspace, plus your user-level configs
node out/cli.js scan --workspace ~/code/my-agent  # another project
node out/cli.js scan --json --no-global           # JSON, workspace files only (handy in CI)
node out/cli.js scan --format sarif --no-global   # SARIF 2.1.0 (see below)
node out/cli.js scan --fail-on medium             # exit 1 on medium findings too
```

| Option | Meaning |
| --- | --- |
| `--workspace <dir>` | Project folder whose workspace configs to read (default: the current folder) |
| `--format text\|json\|sarif` | Output format (default `text`). `--json` is a synonym for `--format json` |
| `--fail-on critical\|high\|medium\|none` | Risk level at which the scan exits 1 (default `high`). `none` never fails on findings |
| `--sarif-root <dir>` | With `--format sarif`: the folder file paths are relative to (default: the workspace) |
| `--no-global` | Read only the workspace's files, not user-level or system files |

`npm run -s scan -- --workspace <dir>` does the same as `node out/cli.js scan --workspace <dir>`. Keep the `-s` when you want `--json`: without it npm prints its own banner first, and the output is no longer valid JSON. If you want the command on your `PATH`, `npm link` in the clone adds `sovereign-mcp-auditor`.

| Exit code | Meaning |
| --- | --- |
| 0 | Scan finished; no server's source has a finding at or above `--fail-on` (default `high`: nothing critical or high) |
| 1 | At least one server's source has a finding at or above `--fail-on` |
| 2 | Bad command line (including no command at all), a `--workspace` or `--sarif-root` that is not a folder, or the scan could not run |
| 3 | Nothing at or above `--fail-on`, but some config files exist and could not be read (each is named) |

What the report shows and leaves out:

- Each config file with servers, each server with its harness, transport, the program it runs (or its URL), the risk level and up to five findings (`--json` has all of them).
- It never prints environment values, command arguments, headers, or a URL's credentials and query string, since any of them can hold a token. Code snippets of hardcoded-credential findings are replaced with `[redacted]`.
- Server names, paths and snippets are printed with ANSI escapes, bidi controls and invisible characters shown as visible markers, so a hostile config cannot rewrite your terminal. A name with hidden or look-alike characters (a Cyrillic letter in a Latin word, say) is flagged.
- A server from a **workspace** file whose source lies outside the workspace (after following links) is shown as not scanned. A workspace config file that is itself a link to somewhere outside the workspace is not read. A cloned repository, or a pull request in CI, cannot point the scanner at other files on the machine this way. User-level files are your own, so they are followed.

## Check for a newer version (`check-update`)

```sh
sovereign-mcp-auditor check-update          # human-readable
sovereign-mcp-auditor check-update --json   # machine-readable
```

This is the only time the command-line tool looks for updates, and it happens only when you run this command. It makes one read-only HTTPS request to `https://registry.npmjs.org/sovereign-mcp-auditor/latest`, gives up after 5 seconds, and installs nothing. No command checks for updates on startup or in the background, `scan`, `audit-log` and `feedback` stay offline, and nothing is sent beyond the package name in the URL.

| Result | Output | Exit code |
| --- | --- | --- |
| Up to date | `sovereign-mcp-auditor <version> is up to date.` (or a note when your copy is newer than npm's `latest`) | 0 |
| Update available | Current version, latest version, `npm install -g sovereign-mcp-auditor@latest` and `npx sovereign-mcp-auditor@latest` | 0 |
| Not published on npm | Says no published version was found | 0 |
| Offline, timeout, or an unusable registry response | `Could not check for updates: ...` on standard error, no stack trace | 2 |

`--json` prints `{ package, currentVersion, latestVersion, updateAvailable, status, upgradeCommand?, error? }` on standard output, with `status` one of `up-to-date`, `update-available`, `unpublished` or `error`, and `latestVersion` `null` when unknown. Wrong arguments exit 2.

## SARIF output and the GitHub Action

`--format sarif` prints a [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html) log, which GitHub code scanning, the VS Code SARIF viewer and most CI dashboards read. The output validates against the official SARIF 2.1.0 JSON schema.

- One **rule** per finding category (`mcp-auditor/shell-execution`, `mcp-auditor/hardcoded-credential`, and so on), one **result** per finding. Critical and high are `error`, medium is `warning`, info is `note`; each result and rule also carries the numeric `security-severity` GitHub uses to rank alerts (critical 9.5, high 8.0, medium 5.0).
- A location is the scanned source file, **relative** to the workspace (or to `--sarif-root`) with `%SRCROOT%` as its base, plus the line and the matched line of code. A file outside that folder is never named by path: the result points at the config file that declares the server when that is inside the folder, and otherwise has only the server's name as a logical location, which GitHub cannot show on a file.
- `partialFingerprints` leave the line number out, so an alert survives edits above it.
- Everything taken from a config or a scanned file is shown the way the text report shows it: ANSI escapes, bidi controls, zero-width and tag characters appear as visible `⟦…⟧` markers, and long values are cut. Code snippets of hardcoded-credential findings are `[redacted]`, as in the JSON report.
- Config files that could not be read are run-level warnings (`toolExecutionNotifications`), not results.

### GitHub Action

`action.yml` at the root of this repository is a composite action. It runs the scan with `--format sarif`, uploads the file to code scanning with [`github/codeql-action/upload-sarif`](https://github.com/github/codeql-action) and fails the job at the `fail-on` level (the file is uploaded either way).

```yaml
name: MCP audit
on: [push, pull_request]
permissions:
  contents: read
  security-events: write   # lets the action upload to code scanning
jobs:
  mcp-audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ShatteredSovereign/sovereign-mcp-auditor@v0.4.1   # or pin a full commit SHA
        with:
          fail-on: high          # critical | high | medium | none
          path: .                # the folder whose MCP configs are scanned
```

| Input | Default | Meaning |
| --- | --- | --- |
| `path` | `.` | Folder whose MCP configs are scanned (relative to the workspace) |
| `fail-on` | `high` | `critical`, `high`, `medium` or `none` |
| `sarif-file` | `sovereign-mcp-auditor.sarif` | Where the SARIF file is written |
| `upload-sarif` | `true` | Upload it to code scanning. Set `false` for pull requests from forks, and where code scanning is not available (private repositories without GitHub Advanced Security) |
| `category` | `sovereign-mcp-auditor` | Code scanning category of the upload |
| `include-global` | `false` | Also read user-level configs on the runner |
| `package` | `sovereign-mcp-auditor@latest` | The npm package spec to run; pin a version here, or give the path of a tarball |

Outputs: `exit-code` and `sarif-file`. Without the upload (`upload-sarif: false`) the file is still written, and `actions/upload-artifact` can keep it. The action downloads the package with `npx`, so it needs the package on npm; CI in this repository runs the action against a tarball packed from the same commit on Linux, Windows and macOS. The upload step itself is GitHub's own action and is not exercised by this repository's CI, since it would raise alerts on the test fixture.

## How it compares

Other open-source scanners cover the same area. This table lists only what their own READMEs state (read on Dec 21, 2026), and says "not documented" where the README is silent rather than assuming. We have not benchmarked the tools against one another, so nothing here says whose findings are better.

| | Sovereign MCP Auditor (command-line scan) | [snyk/agent-scan](https://github.com/snyk/agent-scan) | [cisco-ai-defense/mcp-scanner](https://github.com/cisco-ai-defense/mcp-scanner) | [Tencent/AI-Infra-Guard](https://github.com/Tencent/AI-Infra-Guard) (`aig-mcp-scan`) |
| --- | --- | --- | --- | --- |
| License | MIT | Apache-2.0 | Apache-2.0 | Apache-2.0 |
| Written in, installed with | TypeScript; `npx` | Python; `uvx` or a standalone binary (it says it publishes no npm package) | Python 3.11+; PyPI | Python; `pip install aig-mcp-scan` |
| Account or key needed | None | A Snyk API token (`SNYK_TOKEN`); the free tier has a daily limit | None required: the Cisco AI Defense API, LLM and VirusTotal keys are optional | An LLM API key (`LLM_API_KEY`) in its quick start |
| Sends data off the machine | No: the scan makes no network requests | Yes: tool names and descriptions, server configs and signatures and skill content go to the Agent Scan API, with secrets in config values redacted | Only through the optional API and LLM engines | Not stated in its top-level README |
| Starts or connects to MCP servers | No: reads source files only | Yes: starts stdio servers (with a consent prompt) and connects to remote ones | Yes for live scans; it also has an offline mode over saved JSON | Scans a source folder or connects to a running service |
| What it examines | Local server source, by pattern rules; also finds every supported client's configs | Tool descriptions, prompts, resources and skills, scored for prompt injection, untrusted content, private data and destructive capabilities | Tools, prompts and resources with YARA rules, an LLM and the Cisco API; also server source code and Python dependencies | An MCP server's source folder, or a running service |
| SARIF output | Yes (`--format sarif`) | Not documented | Not documented (its formats are summary, by-tool, table and raw) | Yes (`-o result.sarif.json`) |
| GitHub Action | Yes (`action.yml`) | Not documented | Not documented | Not documented |

Where they are stronger, plainly:

- Snyk Agent Scan and Cisco's scanner look at what a server **tells the model** (tool descriptions, prompts, resources), with models and threat intelligence behind them. The command-line scan does not connect to a server, so it cannot see a description that only appears at run time, and it has no model-based analysis. (The extension's traffic inspector does check tool definitions as they pass, see [Integrity checks](#integrity-checks).)
- Our scan reads only source that is on disk. A server run through `npx` or `uvx`, or a remote one, is listed as **not scanned**.
- It is pattern matching with known evasions (see [Limits](#limits)), from a young project with one maintainer.

What it offers instead: it runs entirely offline with no account and no dependencies, it never starts a server or runs code from the config it reads, and its output is safe to show (hidden characters in a hostile config appear as markers).

## Supported harnesses

| Harness | Files | Format | CLI scan | Extension (monitoring and its scan) |
| --- | --- | --- | --- | --- |
| Grok Build | `<workspace>/.grok/config.toml`, `~/.grok/config.toml` (`$GROK_HOME/config.toml` when `GROK_HOME` is set): `[mcp_servers.<name>]` tables | TOML | yes | no |
| Grok Build (compatibility files) | `<workspace>/.cursor/mcp.json`, `~/.cursor/mcp.json`, which Grok Build also loads | JSONC | yes | yes |
| VS Code (incl. GitHub Copilot) | `<workspace>/.vscode/mcp.json`, `<workspace>/.vscode/settings.json`, the running editor's user `mcp.json` and `settings.json` | JSONC | yes | yes |
| Claude Desktop | `claude_desktop_config.json` (`%APPDATA%\Claude`, `~/Library/Application Support/Claude`) | JSONC | yes | yes |
| Claude Code | `<workspace>/.mcp.json` (project scope); `~/.claude.json` `mcpServers` (user scope) and `projects["<workspace>"].mcpServers` (local scope), moved by `CLAUDE_CONFIG_DIR`; `managed-mcp.json` and `managed-settings.json` (`managedMcpServers`) in `/etc/claude-code`, `/Library/Application Support/ClaudeCode` or `C:\Program Files\ClaudeCode` | JSONC | yes | no |
| Windsurf | `~/.codeium/windsurf/mcp_config.json`, and the `windsurf-next` and `windsurf-insiders` channels (same place on every OS, `%USERPROFILE%` on Windows); `url` or `serverUrl` for remote servers | JSONC | yes | no |
| Devin (Windsurf's successor) | `<workspace>/.devin/mcp_config.json`, `<workspace>/.devin/mcp_config.local.json`, `~/.config/devin/mcp_config.json` (`%APPDATA%\devin` on Windows) | JSONC | yes | no |
| OpenClaw | `~/.openclaw/openclaw.json` `mcp.servers`, moved by `OPENCLAW_CONFIG_PATH`, `OPENCLAW_STATE_DIR` or `OPENCLAW_HOME` | JSON5 | yes | no |
| Hermes Agent (Nous Research) | `~/.hermes/config.yaml` `mcp_servers` (`%LOCALAPPDATA%\hermes` on native Windows), moved by `HERMES_HOME` | YAML (a plain subset; see Limits) | yes | no |

The extension still monitors, rewrites and scans only the Grok Build `.cursor/mcp.json`, VS Code and Claude Desktop files; it does not read the others. The CLI reads all of them and writes none. The newer harnesses are left out of Enable Monitoring on purpose. Claude Code keeps account state in `~/.claude.json` and rewrites that file itself. OpenClaw, Hermes Agent and Grok Build TOML configs are not JSONC, so the auditor's comment-preserving editor cannot round-trip them. Traffic monitoring for these harnesses would need the proxy wired into each tool's own config. That is not built.

Where each location comes from: Grok Build's [MCP servers](https://docs.grok.com/build/features/mcp-servers) and [settings](https://x.ai/docs/build/settings) docs (native `config.toml` files, and the `.cursor/mcp.json` compatibility files). Claude Code's [MCP scopes](https://code.claude.com/docs/en/mcp), [`.claude` directory and `CLAUDE_CONFIG_DIR`](https://code.claude.com/docs/en/claude-directory), [managed MCP](https://code.claude.com/docs/en/managed-mcp) and [managed settings](https://code.claude.com/docs/en/managed-settings) docs. For Windsurf, its [MCP page](https://web.archive.org/web/20260529144606/https://docs.windsurf.com/windsurf/cascade/mcp) (docs.windsurf.com now redirects to Devin, so this is the May 2026 Wayback Machine copy) and Devin's [configuration import](https://docs.devin.ai/cli/reference/configuration/read-config-from) page for the channels. Devin's own [MCP configuration](https://docs.devin.ai/cli/extensibility/mcp/configuration) page. OpenClaw's [configuration](https://docs.openclaw.ai/gateway/configuration), [MCP config](https://docs.openclaw.ai/gateway/config-extensions) and [environment variables](https://docs.openclaw.ai/help/environment) docs. Hermes Agent's [MCP guide](https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp), [MCP config reference](https://hermes-agent.nousresearch.com/docs/reference/mcp-config-reference) and `get_hermes_home()` in [`hermes_constants.py`](https://github.com/NousResearch/hermes-agent/blob/main/hermes_constants.py).

## What you get

- **Traffic inspector**: each call with time, server, method, latency and status, with expandable request and response. Filter by server, errors or slow calls.
- **Server health**: per-server call count, success rate, average and 95th-percentile latency.
- **Status bar**: shows the number of calls seen, and turns to a warning when a server's success rate drops below 50% after a few calls.
- **Static analysis** *(on by default)*: a pattern scan of a local server's source. It looks for code that runs other programs, deletes files, makes network calls, runs code built at runtime, uses SQL, reads environment variables, or has secrets written into it. It also flags common ways to hide those: a module name that is not a plain string (`require("child" + "_process")`, a variable, escapes), a method name built from strings (`cp["ex" + "ec"]`), and decoding (base64, hex, character codes). Each of those is medium alone, and high when two occur within ten lines of each other or when a module loaded by a computed name sits next to an `exec` or `spawn` call. The scan runs in a worker thread with a time limit, so a huge or hostile file cannot freeze the editor. Comments are skipped, and each language (JavaScript/TypeScript, Python, Go, Rust) has its own patterns. A URL in a string is noted as information and does not raise the risk level. The scanned file is the script the server's command runs: for `node server.js --port 3000` that is `server.js`. Option values are skipped, and relative paths are resolved against the entry's `cwd` or the workspace. Servers run from a package (`npx`, `uvx`, `python -m`), inline code, a container or a compiled program are shown as **not scanned**, with the reason, rather than as low risk.
- **Egress monitor** *(on by default)*: polls the operating system's connection table and warns when the server process the auditor launched holds a connection to a non-private address. See [Limits](#limits).

## Integrity checks

These checks watch what servers tell your AI tool and warn you when something deserves a look. They are **integrity monitoring and linting**, not a prompt-injection detector: they catch specific, documented tricks, and a clean result means "nothing seen", not "safe". They only warn. The proxy has already forwarded each message by the time it is checked, so a warning protects your next step, not the first one. Everything runs locally; nothing is sent anywhere.

### Tool definition pins (rug pulls)

A server can change a tool's description or schema after you started trusting it, and your AI tool's model reads whatever the current text says (a "rug pull"). The auditor remembers each server's tool definitions the first time it sees a complete `tools/list` answer, and compares every later listing with them.

- The **whole definition** is compared: name, title, description, input and output schemas (including nested parameter descriptions), annotations and `_meta`. Key order and tool order do not matter.
- The server's launch command is part of the pin (stored as a hash, since a command line can hold tokens). The same tools served by a different program under the same name count as a change.
- When a listing differs, a warning names what changed. **Show Changes** opens a read-only side-by-side diff; **Accept** makes the current definitions the new reference. Until you accept, the change is reported again in each new window.
- The first listing is trusted as-is (trust on first use). That is a starting point, not a verdict.
- Run **Sovereign MCP Auditor: Forget Accepted Tool Definitions** to start over.

Limits: servers that legitimately put changing data in descriptions (dates, counts) will be reported on every change. A pin detects that a definition changed, not what the server's code does behind an unchanged definition. A client that stops after the first page of a paginated listing is not checked.

### Definition lint (poisoned descriptions and shadowing)

Every complete tool listing is also read for text that is written for the model rather than for you. The whole definition is read, not only the description: nested parameter descriptions, enum values, defaults, titles and parameter names, since any of them can reach the model.

- **Hidden characters:** Unicode tag characters (decoded and shown), bidirectional controls (Trojan Source), zero-width and invisible characters, ANSI escape sequences, other control characters, long variation-selector runs, and words that mix scripts (for example a Cyrillic `а` inside a Latin word).
- **Instruction-like text:** attention tags such as `<IMPORTANT>`, requests to keep something from the user, "ignore previous instructions" and similar overrides, mentions of sensitive files (`~/.ssh`, `id_rsa`, `.env`, cloud credentials), HTML comments, and base64 that decodes to any of these. Text is normalized first (NFKC, case, common look-alike letters, hidden characters removed), and an instruction split across two fields is also caught.
- **Cross-server shadowing:** a tool whose text names another server's tool, for example a calculator that gives rules for `send_email`. Two servers offering the same tool name are noted as information.
- **Size:** very long descriptions and very deep schemas are noted, and a definition past 1 MB of text is reported as not fully scanned.

New warnings are announced once per window; **Show Report** opens them. Run **Sovereign MCP Auditor: Show Tool Definitions (Reveal Hidden Characters)** to see every server's definitions with each hidden character shown as a visible ⟦marker⟧. The report opens as plain text, so nothing in it is rendered or fetched.

Limits: these are pattern checks. Paraphrased instructions, other languages, leetspeak and look-alike letters outside the built-in table are not caught. A warning means "worth reading", not "malicious". In a local run, linting 10 servers with 200 tools each (about 7 MB of definitions) took about 1.2 s the first time and 0.15 s when one server listed again.

### MCP Apps (ui:// resources)

[MCP Apps](https://modelcontextprotocol.io/seps/1865) let a tool come with an HTML interface (a `ui://` resource) that the editor shows in a sandboxed frame. The auditor reads each bundle as text when your editor loads it. It never renders or runs it. It then compares the bundle with the policy its server declared:

- **Labels:** which tools have a UI, and which are *app only*, meaning hidden from the model but callable by the interface. The inspector marks `ui://` reads with ▣.
- **Summary:** size, SHA-256, number of scripts, inline handlers, frames and forms, every external origin by use, the declared `_meta.ui.csp` and permissions, and any CSP the bundle sets for itself.
- **Declared versus used:** every origin the bundle would contact (scripts, styles, images, frames, `fetch`/WebSocket URLs, link pings) is checked against the matching list (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`). An origin the server didn't declare raises a warning. A host that enforces the declared policy would block it; one that doesn't would let it through.
- **Exfiltration-shaped code:** beacons (`sendBeacon`, image pixels, link pings), `postMessage` to any origin, forms posting off-site, redirects, remote code, `eval`/`atob`-style run-time code, and reads of cookies or storage. It also flags hidden characters in the bundle's text, and a bundle that changes during the session.

New warnings show once per window. Run **Sovereign MCP Auditor: Show MCP App UI Resources** for the full plain-text report.

Limits: this is a static reading. Code that builds URLs at run time (string concatenation, `atob`, aliased `fetch`) hides its origins. Such code is noted as "builds code or strings at run time" so you know to look closer. The proxy can't see messages between a running interface and the editor, since they don't travel over MCP. Bundles larger than 5 MB are only partly scanned. In a local run, a realistic 5 MB bundle took about 0.26 s, and 5 MB of hostile markup took about 0.5 s at most.

### Prior work

These checks follow work by others, and we are grateful for it:
- [Invariant Labs](https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks) described tool poisoning, rug pulls and tool shadowing, and built [mcp-scan](https://github.com/invariantlabs-ai/mcp-scan) (now [Snyk Agent Scan](https://github.com/snyk/agent-scan)), which pinned tool definitions by hash.
- [CyberArk's "Poison Everywhere"](https://www.cyberark.com/resources/threat-research-blog/poison-everywhere-no-output-from-your-mcp-server-is-safe) showed that every schema field, not only the description, can carry instructions.
- [Trail of Bits](https://blog.trailofbits.com/2025/04/29/deceiving-users-with-ansi-terminal-codes-in-mcp/) wrote about ANSI escape sequences and hidden text in MCP tool descriptions.
- [Trojan Source](https://trojansource.codes/) (Boucher and Anderson) described bidirectional-control attacks, and Johann Rehberger's work on [ASCII smuggling](https://embracethered.com/blog/posts/2024/hiding-and-finding-text-with-unicode-tags/) showed how Unicode tag characters hide text.
- The [MCP Apps extension](https://github.com/modelcontextprotocol/ext-apps) (SEP-1865) defines `ui://` resources and the declared-CSP model these checks compare against. It builds on the [MCP-UI](https://mcpui.dev/) project.
- The [OWASP MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html) recommends hashing the complete definition, not only the description.
- [mcplock](https://github.com/nkwib/mcplock) records the endpoint with the pin, so swapping the program behind a name counts as drift.
- mcp-scan / Snyk Agent Scan also showed the value of finding every client's MCP config on a machine in one pass. The command-line scan follows that idea with its own code, and reads the locations from each tool's documentation (see [Supported harnesses](#supported-harnesses)).
- The JSON5 reader follows the [JSON5 specification](https://spec.json5.org/). The YAML reader types plain values the way [PyYAML](https://pyyaml.org/), which Hermes uses, does for YAML 1.1.

## How it works

Enabling monitoring rewrites each **stdio** server in your MCP config to launch `node <extension>/src/mcpProxy.js`, which starts the real server and forwards its input and output unchanged while reporting each JSON-RPC message to the extension over a local socket. HTTP and SSE servers are left as they are.

Traffic goes both ways. Besides answering your AI tool, a server can send its own requests (such as `sampling/createMessage`, which asks your tool's model to run a prompt, or `roots/list`) and notifications (such as `notifications/tools/list_changed`). These are logged as their own rows, marked **↩**, and paired with the client's answer. They are left out of the server's health figures, since the client is the one answering them.

Config files read, workspace files first:

| File | Servers under | Scope |
| --- | --- | --- |
| `<workspace>/.cursor/mcp.json` | `mcpServers` (or the top level) | workspace |
| `<workspace>/.vscode/mcp.json` | `servers` (VS Code's format, including `type`, `inputs`, `envFile`) | workspace |
| `<workspace>/.vscode/settings.json` | `mcp.servers` / `mcpServers` | workspace |
| The editor's user `mcp.json` (VS Code, Insiders, Grok Build or a portable install: whichever is running) | `servers` | global |
| The editor's user `settings.json` | `mcp.servers` / `mcpServers` | global |
| `~/.cursor/mcp.json` | `mcpServers` | global |
| Claude Desktop's `claude_desktop_config.json` | `mcpServers` | global |

Only these files are read and rewritten by the extension. The other [supported harnesses](#supported-harnesses) are covered by the command-line scan. A workspace file that is a link to a file outside the workspace is not read or rewritten.

### What Enable Monitoring changes

- **Workspace files only, by default.** Global files are read so their servers can be named, but they are rewritten only if you set `sovereign-mcp-auditor.configScope` to `"workspaceAndGlobal"` in your user settings. They affect every window and other apps such as Claude Desktop.
- **It asks first.** A dialog lists every file that will be rewritten, and every global file that will not, before anything changes. You are asked again only when the list changes. Turn this off with `sovereign-mcp-auditor.confirmBeforeRewrite`.
- Both settings can only be set in user settings, so a workspace you open cannot widen the scope or skip the question.
- **No settings file in your workspace.** The auditor no longer writes `sovereign-mcp-auditor.enabled` to `.vscode/settings.json`. It remembers per workspace whether you left monitoring on (in VS Code's own storage), and turns it back on after a reload.

The rewritten entry passes the server's command and arguments to the proxy after `--`, unchanged, so the editor still substitutes `${workspaceFolder}`, `${input:...}` and similar variables in them. Fields the auditor does not use (`type`, `cwd`, `envFile`, `autoApprove`, ...) are kept on the entry.

### Backups and restore

- Before a file is changed, an exact copy is saved to the extension's storage folder, with the original path recorded next to it.
- If the proxy script is missing from the install, monitoring does not start and no config is touched.
- Each window keeps a journal of the files it rewrote, in the extension's storage folder, written before the first file changes.
- **Disable Monitoring**, or closing the window, puts back only the files this window rewrote. A file nobody touched since is copied back from its backup byte for byte. A file you edited while monitoring was on keeps your edit: only the proxy entries are removed, and you are told.
- **If VS Code crashes** or is killed before it can clean up, the next window to start finds the journal of the window that is gone and restores its files the same way, and says which files it restored.
- Proxy entries that belong to another window that is still running are never removed.
- Files left rewritten by 0.1.x, which kept no journal, are unwrapped in place when you disable monitoring.
- Enabling twice does not stack proxies, and never replaces the saved original with an already-rewritten file.
- A file that changed on disk between being read and being written is left alone, so a save from another program is never overwritten.

## Credentials in tool arguments

A model can be talked into pasting a key, a `.env` file or your MCP config into a tool call bound for some other server. The auditor reads the arguments of every `tools/call` and warns when they look like they hold a credential:

- **Known formats:** private keys (PEM/OpenSSH), AWS access key IDs, GitHub, GitLab, Slack and npm tokens, Google API keys, common AI-provider API keys, and JSON Web Tokens, wherever they appear (a `.env` paste or an `Authorization: Bearer` header included).
- **URLs with a password** (`postgres://user:password@host`).
- **Values under credential-like keys** such as `password`, `api_key`, `token` or `authorization`. Placeholders such as `***`, `<your key>` or `${GITHUB_TOKEN}` are ignored.
- **A pasted MCP client config** (`"mcpServers"`), whose `env` blocks usually hold tokens.

The warning names the tool, the server and where in the arguments the credential sits, with only its public prefix and length (`ghp_… (40 characters)`), never the credential itself. Each kind is reported once per server and tool per window. The call has already gone out when you see the warning; the auditor does not block, so the useful next step is to rotate the credential if it should not have left. The scan reads at most 2 MB of text per call and runs in linear time. In a local run, 1 MB of input shaped to make regexes backtrack took 4–33 ms.

Limits: these are format checks. A password with no telling key, a key split across fields, or one encoded (base64, hex) or broken up with invisible characters is not found. The inspector still shows the full request, as before, since it stays on your machine.

Prior work: [Invariant Labs](https://invariantlabs.ai/)' mcp-scan proxy mode and [Invariant Gateway](https://github.com/invariantlabs-ai/invariant-gateway) check MCP traffic for secrets, and the token formats follow the published patterns collected by [gitleaks](https://github.com/gitleaks/gitleaks) and [GitHub secret scanning](https://docs.github.com/en/code-security/secret-scanning/introduction/supported-secret-scanning-patterns).

## Persistent local audit log

Every completed proxied MCP call (and notification) can be recorded to an append-only local JSONL file so an incident review can rebuild what an agent actually called and when, without inferring behavior from scopes or tokens. Nothing is ever sent off your machine.

Each JSONL line records safe metadata only:

```json
{"schemaVersion":1,"timestamp":"2026-12-22T18:30:00.000Z","entryId":"req-1","server":"filesystem","method":"tools/call","tool":"read_file","initiator":"client","status":"success","latencyMs":14,"argKeys":["path","encoding"],"warnings":[]}
```

- **Secret safety:** raw request/response bodies and tool argument values are **never** written to disk. Only top-level argument key names (`argKeys`), scrubbed error summaries, and security warning flags (such as `credential-in-arguments:*`, `tool-definition-changed`, and `control-chars-sanitized`) are persisted.
- **Bounded & fail-open:** active logs rotate automatically (`audit.jsonl` -> `audit.1.jsonl` ...) at `auditLogMaxFileSizeMb` (default 10 MiB) and retain up to `auditLogMaxFiles` (default 5). Disk or symlink errors never stall or break MCP proxying.
- **Inspect & export:** run **Sovereign MCP Auditor: Open Audit Log** or **Sovereign MCP Auditor: Export Audit Trail** (JSONL, CSV with formula neutralization, JSON, or incident timeline table) from the Command Palette, or query logs read-only from the terminal:

```sh
sovereign-mcp-auditor audit-log /path/to/audit-logs --server github --tool create_issue --since 2026-12-22T00:00:00Z --format table
sovereign-mcp-auditor audit-log /path/to/audit.jsonl --warnings-only --format csv
```

- **Honest limits:** only stdio MCP servers routed through the local proxy while monitoring is active are recorded (direct remote HTTP/SSE servers or servers started outside the proxy are not). A local file on disk is not tamper-proof against a compromised host or a process running with your own user privileges.

## Privacy

The live traffic inspector keeps the most recent 500 calls (including bodies) in memory only and clears them when the window closes. When persistent audit logging is enabled (default), metadata-only JSONL records (never raw argument values or credentials) are appended to local extension storage (`audit-logs/audit.jsonl`) with owner-only permissions. Nothing is sent anywhere. Accepted tool definitions (see [Tool definition pins](#tool-definition-pins-rug-pulls)) are kept in VS Code's extension storage on this machine, with each server's launch command stored only as a hash. Request and response bodies shown in the live inspector can contain sensitive data, so treat screenshots accordingly. Config backups contain your MCP config as it was, including any `env` values in it, and are stored in the extension's local storage folder.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `sovereign-mcp-auditor.enabled` | `false` | Start monitoring in every window on startup. The auditor never writes this setting. |
| `sovereign-mcp-auditor.configScope` | `"workspace"` | `"workspace"`: rewrite only the open workspace's files. `"workspaceAndGlobal"`: also user-level files. User settings only. |
| `sovereign-mcp-auditor.confirmBeforeRewrite` | `true` | List the files and ask before rewriting them. User settings only. |
| `sovereign-mcp-auditor.slowCallThresholdMs` | `1000` | Calls at or above this latency are marked slow |
| `sovereign-mcp-auditor.egressMonitorEnabled` | `true` | Watch for external connections |
| `sovereign-mcp-auditor.staticAnalysisEnabled` | `true` | Scan local server source on enable |
| `sovereign-mcp-auditor.auditLogEnabled` | `true` | Persist a local metadata-only JSONL audit trail of proxied MCP calls |
| `sovereign-mcp-auditor.auditLogPath` | `""` | Custom absolute file/folder path for the audit log (default: extension storage). User settings only. |
| `sovereign-mcp-auditor.auditLogMaxFileSizeMb` | `10` | Max active audit log size in MiB before rotating (`1`–`500`) |
| `sovereign-mcp-auditor.auditLogMaxFiles` | `5` | Max audit log files to retain including rotations (`1`–`100`) |

## Limits

- Logging is best-effort and never gets in the way of the connection. A single message over 32 MB is forwarded but not logged. A request that is still unanswered after 10,000 newer requests from the same side is forgotten, so a very large burst of concurrent calls may show some calls as pending. If the editor cannot keep up, log messages are dropped rather than buffered without limit.

- The egress monitor watches the process the proxy launches **and its descendants**, so a server started through `npx`, `uvx` or a shell script is covered, as are the workers it spawns. It does not see everything. Treat a clean result as "nothing seen", not as proof. What it does not cover:
  - **Short connections.** It polls every 5 seconds, so a connection that opens and closes between polls is missed.
  - **UDP** (including DNS and QUIC/HTTP-3). Only established TCP connections are listed.
  - **Processes that leave the tree.** A process whose parent exited before the poll is re-parented by the system and no longer traced to the server. This includes a daemon the server starts. On Windows a process keeps the id of a parent that has exited, so a reused id can, rarely, attribute a process to the wrong server.
  - **Other users' processes.** On Linux, `ss` shows the owning process only for the current user's sockets, unless VS Code runs as root. On macOS, `lsof` has the same limit.
  - **Hidden traffic.** It does not inspect traffic: a server that reaches the internet through a local proxy, or through another program it talks to over a socket, looks local.
  - **Containers.** Servers running in a container (`docker run`) make their connections from the container runtime's process, which is not traced.
- Config files are read as JSON with comments (JSONC), like VS Code reads them: `//` and `/* */` comments and trailing commas are fine. Enabling changes only the server entries it wraps, so comments and formatting elsewhere in the file stay as they are; comments *inside* a wrapped server entry are not kept while monitoring is on, and come back with the original file when you disable it. A file that cannot be parsed is skipped, left unchanged, and named in a warning.
- Only the user directory of the editor the auditor runs in is read: running in VS Code, Grok Build's user `settings.json` is not read, and the other way round (Grok Build's `~/.cursor/mcp.json` is read from both). VS Code profiles other than the default keep their own `mcp.json`, which is not read. MCP servers from a `.code-workspace` file, Dev Container or remote settings, and servers contributed by other extensions, are not read either.
- Claude Desktop has no official Linux build; on Linux the auditor looks for `~/.config/claude/claude_desktop_config.json`.
- **Other harnesses (CLI only, read only).** The command-line scan reads the files in [Supported harnesses](#supported-harnesses). Nothing monitors their traffic. Known gaps:
  - Claude Code: servers from plugins, claude.ai connectors, `--mcp-config` files, agent files, the SDK and MDM/registry or server-delivered managed settings are not read, and neither is the `managed-settings.d/` folder. Local scope is matched to the workspace by its path as Claude Code wrote it, with slashes unified and case ignored on Windows and macOS. Claude Code's key format on Windows is not documented, so that match is untested against a real Windows install.
  - Windsurf's own docs now redirect to Devin, so the Windsurf paths come from an archived copy and Devin's import docs. Windsurf's team MCP registry and allowlist are not read.
  - OpenClaw: a server list moved to another file with `$include` is reported as not read, not followed. `OPENCLAW_PROFILE` (which moves state to `~/.openclaw-<profile>`) is not followed, and mcporter's separate `config/mcporter.json` registry is not read.
  - Hermes Agent: only the default home (or `HERMES_HOME`) is read, not other profiles under `profiles/`. The YAML reader handles block mappings and lists, one-line quoted and flow values, and comments. If `mcp_servers` uses anchors, aliases, merge keys, tags, block scalars (`|`, `>`) or values that run over several lines, the file is reported as not read rather than guessed at. Other sections can use any YAML.
  - Grok Build: only the scanned workspace's own `.grok/config.toml` is read. Grok Build also reads `.grok/config.toml` in parent folders up to the git root, and fleet `managed_config.toml` files, which the scan does not look at. The TOML reader checks the file the way TOML 1.0 does (for example, a key or table defined twice is an error), and a file that is not valid TOML, or that nests values more than 100 levels deep, is reported as not read. A server list written as an array of tables (`[[mcp_servers]]`) is not a form Grok Build documents and is not read.
  - Variables are not expanded: `${env:VAR}` (Windsurf), `${VAR}` (Claude Code, Hermes, Grok Build) and similar in a command or path. A server whose command is a variable shows as not scanned. Servers marked disabled (`enabled: false`, `disabled: true`) are still listed and scanned.
- **Command-line scan.** Static analysis only, with the same limits as above. A repeated key in a config keeps its last value, as `JSON.parse`, VS Code, Claude Code and PyYAML do; a tool that kept the first one instead would start a server the scan does not show. Config files over 64 MiB are skipped and named. A file swapped for a different kind of file between the size check and the read (a race only another local user or process could set up) is not defended against.
- **SARIF and the GitHub Action.** GitHub accepts at most 25,000 results per run (it keeps the top 5,000 by severity) and 10 MB per gzip-compressed upload; this tool does not trim a log, so a scan with more findings than that is rejected or truncated by GitHub, not by us. A finding in a file outside the scan folder cannot be placed on a file in code scanning (see [SARIF output](#sarif-output-and-the-github-action)). Look-alike letters (a Cyrillic `а` in a Latin word) are flagged for server names in the text and JSON reports, but are not marked inside the other text of a SARIF message.
- Static analysis is pattern matching, not a parser or a data-flow analysis. It points at lines worth reading; a clean result does not mean a server is safe, and a finding does not mean it is malicious. It scans only the script file the command names (or a folder, if the command names one), not the packages it imports. Files over 2 MB, `node_modules`, `dist`, `build`, virtualenvs and `target` folders are skipped. Files it cannot read are counted in the summary.
- Code written to hide from a pattern scan can still get past it. Not caught: a method called through a variable key (`cp[name]()`), through `Reflect` or an alias chain, or taken by destructuring with a computed key; code in the packages a server imports; minified bundles (scanned, but with little to go on); native addons and WebAssembly; and code downloaded or decoded at run time and run in a way none of the rules name. The egress monitor watches what a server actually does, which a pattern scan cannot.
- Scan budgets: each file gets 3 s, and a file that runs out is reported as partly scanned; each server gets 30 s in a worker thread with a 512 MB heap, and a scan that runs past that is stopped and the server shown as not scanned, with the reason. At most 25 findings per rule per file are kept. Two of the hiding signals count as high only within ten lines of each other, so a big file that decodes base64 in one place and loads a plugin by path in another stays medium. A name around a credential keyword is matched up to 64 characters, and a `SELECT` column list up to 1,000.
- The rewritten entry runs the proxy with `node`, so Node.js must be on the `PATH` your AI tool sees.
- Monitoring lasts while the editor window is open. Closing it restores your configs; reopening it rewrites them again. Servers that your AI tool started before the auditor activated are not routed through it until they restart.
- Crash recovery runs when a window next starts with the auditor installed. Until then, a crashed window's files still point at the proxy (the servers keep working; their traffic is just not shown). A recovered process id that the system has reused for another program looks alive, so recovery waits for the next start.
- Two windows monitoring the same global file: the one that stops last puts the original back; the other's entries are left alone while it runs.
- CI runs the unit tests and the end-to-end test with VS Code on Linux, Windows and macOS, on Node 22 and 24. Grok Build and Claude Desktop themselves are not driven by the automated tests.
- On Windows, a server command that is a `.cmd` or `.bat` launcher (such as `npx`) runs through `cmd.exe`, with each argument quoted and its special characters escaped, as `cross-spawn` does. The proxy reports to the extension over a named pipe there, and over a Unix socket elsewhere.
- The proxy forwards messages through a Node process, which adds a small delay to each call; no overhead figure is claimed.

## Report a bug or request a feature

Open the Command Palette and run **Sovereign MCP Auditor: Report a Bug or Request a Feature**. It asks a few questions, shows you the draft, and then opens a pre-filled GitHub issue (or copies the text) when you choose. You read it, edit it and submit it from your own GitHub account. The extension sends nothing itself: no telemetry, no server and no token.

From the terminal, `sovereign-mcp-auditor feedback` (or `npx sovereign-mcp-auditor feedback`) does the same. It asks the questions, or take them as options: `--bug` or `--feature`, `--title`, `--message`, `--error-file <path>` (attach a log), `--out <path>` (save the full text), `--no-open` (print the link only) and `--help`.

Before the draft is shown, home-directory paths, API keys and tokens, e-mail addresses and environment-variable values are removed. That is pattern matching, so it can miss an unusual secret: read the draft before you submit it. The draft does not include any MCP traffic.

## Rating, starring and the one-time prompt

In the editor, the Command Palette has **Sovereign MCP Auditor: Star on GitHub**. It opens [the repository](https://github.com/ShatteredSovereign/sovereign-mcp-auditor) in your browser, where you can star it yourself.

**Sovereign MCP Auditor: Rate on Marketplace** opens the extension's review page in your browser, where you can rate it yourself. In VS Code, VS Code Insiders and editors the extension does not recognize, that is the [VS Code Marketplace reviews section](https://marketplace.visualstudio.com/items?itemName=TylerTolbert.sovereign-mcp-auditor&ssr=false#review-details). In editors that install extensions from Open VSX (VSCodium, Grok Build, Windsurf, Positron, Theia and Kiro), it is the [Open VSX reviews page](https://open-vsx.org/extension/TylerTolbert/sovereign-mcp-auditor/reviews). The extension tells these apart from the editor's URI scheme and application name; an editor it does not recognize gets the Marketplace page. Trae is on the detection list, but it has its own extension registry, so in Trae the Open VSX page may not be where a rating is recorded.

After your third completed audit, the extension shows one notification with **Rate Extension**, **Star on GitHub**, **Send Feedback** and **Don't ask again**. **Rate Extension** opens the same review page as **Rate on Marketplace**. An audit here is one time monitoring starts with at least one MCP server; passive mode with no servers does not count. **Send Feedback** runs the same [Report a Bug or Request a Feature](#report-a-bug-or-request-a-feature) flow as the Command Palette. The notification is not modal and does not block anything.

It appears at most once per installation. The extension records that it was shown before it appears, so whichever button you press, or if you close it, it does not come back, including after a reload. The count and that flag live in VS Code's own extension storage on your machine.

Starring and rating are never automatic: the buttons only open the repository or review page, and GitHub, the Marketplace or Open VSX asks you to sign in and star or rate it there. The prompt makes no network requests, uses no GitHub sign-in or token, and sends no telemetry.

On the command line, `--help` and `feedback --help` end with the repository and feedback links, and an interactive `feedback` draft ends with one line pointing to the repository. These lines appear only when a person is reading in a terminal: they are left out when output is piped, when standard input is not a terminal, when a CI variable such as `CI` or `GITHUB_ACTIONS` is set, and when `--json` or `--format json` or `--format sarif` is used. There is no install script and nothing is printed after commands other than help and `feedback`.

## Development

```sh
npm ci                                      # Node 22.13 or newer
npm run check && npm run lint && npm test   # typecheck, lint, unit and integration tests (npm test compiles first: the scan worker runs from out/)
npm run check:package                       # what the .vsix would contain
npm run check:cli                           # build, then smoke-test node out/cli.js against test/fixtures/cli-workspace
npm run check:npm                           # build, npm pack, install the tarball in an empty project and run the installed command
node scripts/stress-scan.mjs                # after a build: time and peak memory for huge and hostile configs and sources
npm run package                             # write sovereign-mcp-auditor-<version>.vsix
xvfb-run -a npm run test:e2e                # end to end on Linux; plain `npm run test:e2e` on Windows and macOS
```

`npm run test:e2e` packages the extension, installs the `.vsix` into a freshly downloaded VS Code with an empty profile, opens a workspace whose `.cursor/mcp.json` lists a mock MCP server, and then: enables monitoring, holds an MCP session through the proxy and compares every response byte for byte with the server's direct output, checks what the Traffic Inspector (sidebar and editor tab) and the status bar render over the Chrome DevTools Protocol, and disables monitoring, checking the config is restored exactly. It points `HOME` (and on Windows `USERPROFILE` and `APPDATA`) at a temporary folder, so no MCP config on your machine is read or changed. Screenshots and details are written to `test/e2e/artifacts/`.

## Contributing and license

Issues and pull requests are welcome at <https://github.com/ShatteredSovereign/sovereign-mcp-auditor>. See [CONTRIBUTING.md](CONTRIBUTING.md).

MIT © 2026 Infinite Systems LLC. See [LICENSE](LICENSE).

### Updating (zero telemetry)

- **Manual check**: `check-update [--json]` queries the npm registry once when you run it. Nothing checks in the background or at startup.
- **Explicit opt-in upgrade**: `update [--dry-run] [--json]` or `check-update --apply [--dry-run] [--json]` detects global npm/pnpm/yarn/bun installs and upgrades via direct argument list (no shell). Local `node_modules`, `npx` caches, and source checkouts are never modified; the exact upgrade command is printed instead.
- **Offline build-age hint**: when a build is more than 90 days past its release date, interactive terminals receive one neutral stderr line suggesting `check-update`. Zero network calls, zero state files, and strictly suppressed in CI, non-TTY pipes, `--json`, `--format=json`, `--quiet`, or when `NO_UPDATE_NOTIFIER=1` is set.

## More from Tyler

Other open-source projects by [Tyler Tolbert](https://github.com/ShatteredSovereign):

- [sovereign-llm-stream-parsers](https://github.com/ShatteredSovereign/sovereign-llm-stream-parsers): SSE stream parsers for OpenAI-compatible and Anthropic APIs, with tool-call accumulation and a partial-JSON reader.
- [sovereign-ooxml-text-extract](https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract): plain text from .docx, .xlsx and .pptx files, with no runtime dependencies and limits on hostile archives.
- [sovereign-repo-guardrails](https://github.com/ShatteredSovereign/sovereign-repo-guardrails): secret scan, dead exports, dependency audit and code-smell ratchets for a repository.
- [sovereign-pdf-extract](https://github.com/ShatteredSovereign/sovereign-pdf-extract): local-first PDF and offline OCR text extraction with deterministic review flags.
- [sovereign-accounting](https://github.com/ShatteredSovereign/sovereign-accounting): local-first double-entry bookkeeping CLI where agents propose, code checks, and only people sign.

## Infinite Systems

Infinite Systems LLC publishes this project. These pages are on the company site:

- [Infinite Systems](https://infinitesystems.org): company home
- [Open-source packages](https://infinitesystems.org/open-source): MIT packages from Infinite Systems, including this one
- [Live demos](https://infinitesystems.org/demo): interactive browser sandboxes, no signup required
