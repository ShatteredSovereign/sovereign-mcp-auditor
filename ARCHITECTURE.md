# Architecture

`sovereign-mcp-auditor` is a zero-dependency VS Code / Grok Build extension and standalone CLI for auditing Model Context Protocol (MCP) configurations, local server source code, tool definitions, and live JSON-RPC traffic.

## Module Layers

- **Extension Host & UI (`src/extension.ts`, `src/extensionCommands.ts`, `src/auditorPanel.ts`, `src/monitorController.ts`, `src/readOnlyDocs.ts`, `src/pinReview.ts`, `src/lintReport.ts`, `src/uiResourceReport.ts`, `src/starPromptVscode.ts`)**: VS Code commands, webview panel, and read-only inspection views.
- **Standalone CLI & Reporting (`src/cli.ts`, `src/cliArgs.ts`, `src/scan.ts`, `src/scanReport.ts`, `src/sarif.ts`, `src/auditLogCli.ts`, `src/checkUpdate.ts`, `src/feedback*.ts`)**: Read-only config & source scanner, SARIF emitter, audit log reader, and feedback/update commands.
- **Config Discovery & Parsers (`src/configDiscovery.ts`, `src/configFile.ts`, `src/configWriter.ts`, `src/backupStore.ts`, `src/jsonc.ts`, `src/json5.ts`, `src/tomlSubset.ts`, `src/yamlSubset.ts`, `src/canonicalJson.ts`)**: Dependency-free parsers and atomic backup/restore writers for MCP configs across 8 AI tools.
- **Static & Runtime Security Analyzers (`src/staticAnalyzer.ts`, `src/staticRules.ts`, `src/sourceScanner.ts`, `src/scanWorker.ts`, `src/sourceStripper.ts`, `src/definitionLint.ts`, `src/definitionPins.ts`, `src/hiddenText.ts`, `src/argumentScan.ts`, `src/htmlScan.ts`, `src/valueEntropy.ts`, `src/egressMonitor.ts`, `src/processTree.ts`)**: Zero-LLM static source scanning, tool-poisoning detection, rug-pull pin verification, and local egress monitoring.
- **Live Stdio Proxy & Audit Trail (`src/mcpProxy.js`, `src/rpcRouter.js`, `src/jsonRpcFraming.js`, `src/proxyArgs.js`, `src/proxyExit.js`, `src/proxySpawn.js`, `src/ipcServer.ts`, `src/auditLog.ts`, `src/auditLogReader.ts`, `src/trafficLog.ts`)**: Transparent stdio JSON-RPC proxy and append-only JSONL audit trail.
