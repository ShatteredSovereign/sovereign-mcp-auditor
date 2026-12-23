# Contributing

## Setup

You need Node.js 22.13 or newer (ESLint 10 requires it).

```sh
npm ci
npm run check && npm run lint && npm test
npm run check:package && npm run check:cli && npm run check:npm
xvfb-run -a npm run test:e2e    # Linux; plain `npm run test:e2e` on Windows and macOS
```

`npm test` compiles first, because the scan worker and the ReDoS timing tests load the compiled files in `out/`. CI runs all of these on Node 22 and 24 on Linux, macOS and Windows, plus `npm audit` on the full dependency tree.

## CI and the macOS runner queue

The required checks for `main` are the Ubuntu and Windows jobs (`verify`, `e2e` and `action` on `ubuntu-latest` and `windows-latest`, Node 22 and 24). The macOS jobs run too, but they are not required: GitHub's macOS runners often sit in a queue for a long time, so a pull request can merge once the Ubuntu and Windows checks pass, and a macOS result that arrives later is still looked at. A macOS-only failure is treated as a bug and fixed before the next release. The same macOS jobs also run on pushes to `main`, so a queued macOS run still reports on the merged code.

Please make sure the checks pass locally before you open a pull request.

## Where things live

| Area | Files |
| --- | --- |
| Extension entry point, commands and UI wiring | `src/extension.ts` |
| Traffic Inspector page | `src/auditorPanel.ts` (the view), `src/panelHtml.ts` (fills the template), `media/panel/` (HTML, CSS and script) |
| Proxy (plain JavaScript; it runs as its own Node process) | `src/mcpProxy.js`, `src/proxySpawn.js`, `src/proxyArgs.js`, `src/jsonRpcFraming.js`, `src/rpcRouter.js` |
| Config discovery, reading and rewriting | `src/configDiscovery.ts`, `src/configSources.ts`, `src/configReader.ts`, `src/configWriter.ts`, `src/json5.ts`, `src/jsonc.ts`, `src/yamlSubset.ts`, `src/tomlSubset.ts` |
| Static analysis | `src/staticRules.ts` (the rules), `src/staticAnalyzer.ts` (the scan), `src/sourceScanner.ts` and `src/scanWorker.ts` (runs it in a worker thread with a deadline), `src/serverAudit.ts` (which file a server runs) |
| Integrity checks | `src/definitionPins.ts`, `src/definitionLint.ts`, `src/hiddenText.ts`, `src/uiResources.ts`, `src/htmlScan.ts`, `src/argumentScan.ts` |
| Command-line scan | `src/cli.ts`, `src/cliArgs.ts`, `src/scan.ts`, `src/scanReport.ts` (text, JSON, exit codes), `src/sarif.ts` (SARIF 2.1.0) |
| npm package and GitHub Action | `.npmignore` and `src/npmPackageRules.ts` (what the tarball may hold; `npm run check:npm` packs it, installs it and runs the installed command), `action.yml` (CI runs it with `uses: ./`; `scripts/check-action-result.mjs` checks the result) |
| Report a bug or request a feature | `src/feedback.ts` (redaction, report, link; its field ids must match `.github/ISSUE_TEMPLATE/*.yml`, which a test checks), `src/reportIssue.ts` (the editor command's flow), `src/feedbackCli.ts` and `src/feedbackSystem.ts` (the CLI command) |

Tests sit next to the code as `*.test.ts`; `src/testSupport.ts` has the shared helpers. The end-to-end test is in `test/e2e/`.

## Standards

- **Tests.** Every behaviour change comes with a test that fails on the old code. Cover error and skip paths.
- **Regular expressions over untrusted text** (server source, configs, tool definitions, web pages) must run in linear time: bound every repeat a hostile input can stretch, and never put two quantifiers that can match the same text next to each other or inside one another. `src/staticRules.redos.test.ts` times every static-analysis rule on 50,000-character hostile inputs (100 ms each), and `src/untrustedInput.redos.test.ts` does the same for the other entry points. A new rule is covered automatically; a new entry point needs a line there.
- **New static-analysis rules** go in `src/staticRules.ts`, with a test of what they catch and of ordinary code they must not flag (`src/staticRules.test.ts`). Keep the README "Limits" list of what still gets past them honest.
- **The CLI imports no VS Code API** (`src/cliIsolation.test.ts` checks it), and the extension ships no `node_modules`: only Node built-ins at run time.
- **Lint** runs with zero warnings allowed, over `src`, `media`, `scripts` and `test`. Functions stay under the complexity cap in `eslint.config.mjs`; split before raising it.
- **Comments** explain why, not history.
- **Formatting.** See `.editorconfig`: 2 spaces, LF, UTF-8, final newline.

## Dependency updates

Dependabot (`.github/dependabot.yml`) opens weekly pull requests for npm development dependencies, grouped into one, and for GitHub Actions. CI checks them like any other change; nothing merges automatically. It skips major versions of `typescript` (typescript-eslint has to support a TypeScript major first) and `@types/node` (the types follow Node 22, the oldest supported version) and `@types/vscode` (any version: it must not be newer than `engines.vscode`, 1.85, or `vsce` refuses to package). Those move by hand, in a pull request of their own.

## Security issues

Please report them privately, as described in [SECURITY.md](SECURITY.md), not in a public issue.
