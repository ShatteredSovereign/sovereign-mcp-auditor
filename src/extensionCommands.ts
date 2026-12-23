/**
 * extensionCommands.ts — Sovereign MCP Auditor
 *
 * Inspector webview host, status bar, audit-log / report-issue commands, and
 * integrity watchers wired into VS Code during extension activation.
 */

import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AuditorPanel } from "./auditorPanel";
import { globalTrafficLog, TrafficLog } from "./trafficLog";
import type { StaticAnalysisResult } from "./staticAnalyzer";
import { registerReadOnlyDocs } from "./readOnlyDocs";
import { ToolCatalog } from "./toolCatalog";
import { DefinitionPins } from "./definitionPins";
import { PinReview } from "./pinReview";
import { LintReport } from "./lintReport";
import { UiResources } from "./uiResources";
import { UiResourceReport } from "./uiResourceReport";
import { ArgumentWarnings } from "./argumentWarnings";
import { AUDIT_SCHEMA_VERSION, DEFAULT_MAX_FILES, DEFAULT_MAX_FILE_SIZE_BYTES, PersistentAuditLog, resolveAuditLogPath } from "./auditLog";
import { filterAuditRecords, formatAuditTimeline, readAuditLog, type AuditExportFormat } from "./auditLogReader";
import { reportIssue, type ReportIssueUi } from "./reportIssue";
import type { MonitorController } from "./monitorController";

/** Shown inside an editor tab if restoring it after a reload fails. */
function restoreErrorCard(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const safe = message.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? c);
  return `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px"><h2>MCP Traffic Inspector could not be restored</h2><p>${safe}</p><p>Close this tab and run <strong>Sovereign MCP Auditor: Open Traffic Inspector</strong>.</p></body></html>`;
}

/** Surface an unexpected failure from a background or button-driven action instead of swallowing it. */
export function reportFailure(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  void vscode.window.showErrorMessage(`Sovereign MCP Auditor: ${message}`);
}

/** Coordinates the sidebar webview, optional editor-tab panel, and status bar item. */
export class InspectorHost {
  private readonly auditorPanel: AuditorPanel;
  private readonly statusBarItem: vscode.StatusBarItem;
  private editorPanel: vscode.WebviewPanel | undefined;
  private readonly controller: MonitorController;

  constructor(context: vscode.ExtensionContext, controller: MonitorController) {
    this.controller = controller;
    this.auditorPanel = new AuditorPanel(context.extensionUri, () => ({
      entries: globalTrafficLog.getAll(),
      stats: globalTrafficLog.getServerStats(),
      monitoring: controller.monitoring,
      servers: controller.monitoredServerNames(),
      staticAnalysis: controller.staticAnalysisValues(),
    }));
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(
        AuditorPanel.viewType,
        this.auditorPanel,
        { webviewOptions: { retainContextWhenHidden: true } }
      )
    );

    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    this.statusBarItem.command = "sovereign-mcp-auditor.openPanel";
    this.statusBarItem.tooltip = "MCP Auditor — opens beside chat (won't displace it)";
    context.subscriptions.push(this.statusBarItem);
    this.updateStatusBar();
  }

  openOrRevealPanel(context: vscode.ExtensionContext): void {
    if (this.editorPanel) {
      this.editorPanel.reveal(vscode.ViewColumn.Beside);
      return;
    }
    this.attachEditorPanel(
      context,
      vscode.window.createWebviewPanel(
        "sovereign-mcp-auditor.inspector",
        "MCP Traffic Inspector",
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [context.extensionUri] }
      )
    );
  }

  attachEditorPanel(context: vscode.ExtensionContext, panel: vscode.WebviewPanel): void {
    this.editorPanel = panel;
    panel.webview.options = { enableScripts: true, localResourceRoots: [context.extensionUri] };

    const messages = panel.webview.onDidReceiveMessage((msg: { command?: string }) => {
      this.handlePanelCommand(context, panel.webview, msg.command);
    });
    const traffic = globalTrafficLog.onChange((entry) => {
      void panel.webview.postMessage({ type: "update-traffic", entry });
    });
    panel.onDidDispose(() => {
      if (this.editorPanel === panel) this.editorPanel = undefined;
      messages.dispose();
      traffic.dispose();
    });
    panel.webview.html = this.auditorPanel.getHtmlForEditorTab(panel.webview);
  }

  broadcast(message: Record<string, unknown>): void {
    void this.editorPanel?.webview.postMessage(message);
  }

  publishStats(): void {
    const stats = globalTrafficLog.getServerStats();
    this.auditorPanel.updateStats(stats);
    this.broadcast({ type: "update-stats", stats });
  }

  publishMonitoringState(): void {
    const servers = this.controller.monitoring ? this.controller.monitoredServerNames() : [];
    this.auditorPanel.setMonitoringState(this.controller.monitoring, servers);
    this.broadcast({ type: "monitoring-state", enabled: this.controller.monitoring, servers });
  }

  publishStaticAnalysis(serverName: string, result: StaticAnalysisResult): void {
    this.auditorPanel.updateStaticAnalysis(serverName, result);
    this.broadcast({ type: "static-analysis", serverName, result });
  }

  onTrafficEntry(entry: Parameters<AuditorPanel["update"]>[0]): void {
    this.auditorPanel.update(entry);
    if (globalTrafficLog.size % 5 === 0) this.publishStats();
    this.updateStatusBar();
  }

  clearTraffic(): void {
    globalTrafficLog.clear();
    this.auditorPanel.clear();
    this.broadcast({ type: "clear" });
    this.updateStatusBar();
  }

  updateStatusBar(): void {
    const stats = globalTrafficLog.getServerStats();
    const errorServers = stats.filter((s) => s.successRate < 0.5 && s.totalCalls > 2);
    const totalCalls = stats.reduce((s, st) => s + st.totalCalls, 0);

    if (!this.controller.monitoring) {
      this.statusBarItem.text = "$(radio-tower) MCP";
      this.statusBarItem.tooltip = "Sovereign MCP Auditor — click to open";
      this.statusBarItem.backgroundColor = undefined;
    } else if (errorServers.length > 0) {
      this.statusBarItem.text = `$(warning) MCP ${errorServers.length} err`;
      this.statusBarItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else {
      this.statusBarItem.text = `$(radio-tower) MCP ${totalCalls}`;
      this.statusBarItem.backgroundColor = undefined;
    }
    this.statusBarItem.show();
  }

  private handlePanelCommand(context: vscode.ExtensionContext, webview: vscode.Webview, command: string | undefined): void {
    switch (command) {
      case "ready":
        this.auditorPanel.sendSnapshot(webview);
        break;
      case "clear":
        void vscode.commands.executeCommand("sovereign-mcp-auditor.clearTraffic");
        break;
      case "enable-monitoring":
        this.controller.enable(context).catch(reportFailure);
        break;
      case "disable-monitoring":
        this.controller.disable().catch(reportFailure);
        break;
    }
  }
}

/** Register panel serializer and core monitoring/traffic commands. */
export function registerCoreCommands(
  context: vscode.ExtensionContext,
  host: InspectorHost,
  controller: MonitorController,
): void {
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer("sovereign-mcp-auditor.inspector", {
      async deserializeWebviewPanel(panel) {
        try {
          host.attachEditorPanel(context, panel);
        } catch (err) {
          panel.webview.html = restoreErrorCard(err);
        }
      },
    }),
    vscode.commands.registerCommand("sovereign-mcp-auditor.openPanel", () => host.openOrRevealPanel(context)),
    vscode.commands.registerCommand("sovereign-mcp-auditor.enableMonitoring", async () => controller.enable(context)),
    vscode.commands.registerCommand("sovereign-mcp-auditor.disableMonitoring", async () => controller.disable()),
    vscode.commands.registerCommand("sovereign-mcp-auditor.clearTraffic", () => host.clearTraffic()),
    globalTrafficLog.onChange((entry) => host.onTrafficEntry(entry))
  );
}

/** Register integrity watchers, persistent audit log commands, and Report a Bug / Feature. */
export function registerAuditAndIntegrity(context: vscode.ExtensionContext, controller: MonitorController): void {
  const docs = registerReadOnlyDocs(context);
  const catalog = new ToolCatalog();
  const auditLogDir = path.join(context.globalStorageUri.fsPath, "audit-logs");
  const auditWarning = (message: string) => { void vscode.window.showWarningMessage(message); };
  const auditLog = new PersistentAuditLog({ ...readAuditLogSettings(auditLogDir, auditWarning), onWarning: auditWarning });
  const pinReview = new PinReview(new DefinitionPins(context.globalState), docs, (s) => controller.endpointOf(s), (server) => {
    appendPinDriftRecord(auditLog, server);
  });
  const lintReport = new LintReport(() => catalog.listings(), docs);
  const uiResources = new UiResources();
  const uiReport = new UiResourceReport(uiResources, () => catalog.listings(), docs);
  const argumentWarnings = new ArgumentWarnings((message) => vscode.window.showWarningMessage(message));

  context.subscriptions.push(
    vscode.commands.registerCommand("sovereign-mcp-auditor.forgetToolPins", () => pinReview.forgetAll()),
    vscode.commands.registerCommand("sovereign-mcp-auditor.showToolDefinitions", () => lintReport.show()),
    vscode.commands.registerCommand("sovereign-mcp-auditor.showAppResources", () => uiReport.show()),
    vscode.commands.registerCommand("sovereign-mcp-auditor.openAuditLog", () => openAuditLogCommand(auditLog).catch(reportFailure)),
    vscode.commands.registerCommand("sovereign-mcp-auditor.exportAuditLog", () => exportAuditLogCommand(auditLog).catch(reportFailure)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("sovereign-mcp-auditor")) {
        auditLog.configure(readAuditLogSettings(auditLogDir, auditWarning));
      }
    }),
    vscode.commands.registerCommand("sovereign-mcp-auditor.reportIssue", () =>
      reportIssue(reportIssueUi(), {
        packageName: "sovereign-mcp-auditor",
        packageVersion: String((context.extension.packageJSON as { version?: unknown }).version),
        nodeVersion: process.version,
        editor: vscode.env.appName + " " + vscode.version,
      }).catch(reportFailure)
    ),
    globalTrafficLog.onChange((entry) => argumentWarnings.observe(entry)),
    globalTrafficLog.onChange((entry) => { auditLog.observe(entry); }),
    globalTrafficLog.onChange((entry) => {
      if (uiResources.observe(entry)) uiReport.refresh().catch(reportFailure);
      const listing = catalog.observe(entry);
      if (!listing) return;
      pinReview.review(listing).catch(reportFailure);
      lintReport.refresh().catch(reportFailure);
    })
  );
}

function appendPinDriftRecord(auditLog: PersistentAuditLog, server: string): void {
  auditLog.appendRecord({
    schemaVersion: AUDIT_SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    entryId: TrafficLog.generateId(),
    server,
    method: "tools/list",
    tool: null,
    initiator: "server",
    status: "success",
    latencyMs: null,
    argKeys: [],
    warnings: ["tool-definition-changed"],
  });
}

/** Read persistent audit log settings from VS Code configuration. */
function readAuditLogSettings(defaultDir: string, onWarning: (message: string) => void): {
  enabled: boolean;
  filePath: string;
  maxFileSizeBytes: number;
  maxFiles: number;
} {
  const config = vscode.workspace.getConfiguration("sovereign-mcp-auditor");
  const enabled = config.get<boolean>("auditLogEnabled", true);
  const configuredPath = config.get<string>("auditLogPath", "");
  const maxMb = config.get<number>("auditLogMaxFileSizeMb", 10);
  const maxFiles = config.get<number>("auditLogMaxFiles", DEFAULT_MAX_FILES);
  const resolved = resolveAuditLogPath(configuredPath, defaultDir);
  let filePath = path.join(defaultDir, "audit.jsonl");
  if (resolved.ok) {
    filePath = resolved.filePath;
  } else if (enabled) {
    onWarning(`Sovereign MCP Auditor: invalid auditLogPath setting (${resolved.reason}); using default location.`);
  }
  const maxFileSizeBytes = Number.isFinite(maxMb) && maxMb >= 1 ? Math.floor(maxMb * 1024 * 1024) : DEFAULT_MAX_FILE_SIZE_BYTES;
  return { enabled, filePath, maxFileSizeBytes, maxFiles };
}

/** Open the active JSONL audit log file in the editor. */
async function openAuditLogCommand(auditLog: PersistentAuditLog): Promise<void> {
  const target = auditLog.activePath;
  if (!fs.existsSync(target)) {
    void vscode.window.showInformationMessage(`Sovereign MCP Auditor: no audit log file exists yet at ${target}. Enable monitoring and run an MCP call to start logging.`);
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false });
}

/** Export the local audit trail (including rotated files) for incident review. */
async function exportAuditLogCommand(auditLog: PersistentAuditLog): Promise<void> {
  const target = auditLog.activePath;
  const dir = path.dirname(target);
  if (!fs.existsSync(target) && !fs.existsSync(dir)) {
    void vscode.window.showInformationMessage("Sovereign MCP Auditor: no audit log entries exist yet to export.");
    return;
  }
  const picked = await vscode.window.showQuickPick(
    [
      { label: "JSONL (.jsonl)", description: "One JSON record per line (machine-readable)", format: "jsonl" as AuditExportFormat, ext: "jsonl" },
      { label: "CSV (.csv)", description: "Spreadsheet-safe table with formula neutralization", format: "csv" as AuditExportFormat, ext: "csv" },
      { label: "Incident Timeline (.txt)", description: "Human-readable chronological table", format: "table" as AuditExportFormat, ext: "txt" },
      { label: "JSON (.json)", description: "Pretty-printed JSON document with metadata", format: "json" as AuditExportFormat, ext: "json" },
    ],
    { title: "Sovereign MCP Auditor: Export Audit Trail format", ignoreFocusOut: true }
  );
  if (!picked) return;
  const readTarget = fs.existsSync(target) ? target : dir;
  const { records, skippedLines } = readAuditLog(readTarget, { includeRotated: true });
  const filtered = filterAuditRecords(records, {});
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const defaultUri = vscode.Uri.file(path.join(os.homedir(), `mcp-audit-trail-${stamp}.${picked.ext}`));
  const saveUri = await vscode.window.showSaveDialog({
    defaultUri,
    saveLabel: "Export Audit Trail",
    filters: { [picked.label]: [picked.ext] },
  });
  if (!saveUri) return;
  const content = formatAuditTimeline(filtered, picked.format, skippedLines);
  fs.writeFileSync(saveUri.fsPath, content + (content.endsWith("\n") ? "" : "\n"), { encoding: "utf8", mode: 0o600 });
  const skippedNote = skippedLines > 0 ? ` (${skippedLines} malformed line(s) skipped)` : "";
  void vscode.window.showInformationMessage(`Sovereign MCP Auditor: exported ${filtered.length} audit record(s) to ${saveUri.fsPath}${skippedNote}.`);
}


function reportIssueUi(): ReportIssueUi {
  return {
    pickKind: async () => {
      const picked = await vscode.window.showQuickPick(
        [
          { label: "Bug report", description: "Something does not work", report: "bug" as const },
          { label: "Feature request", description: "Something you would like it to do", report: "feature" as const },
        ],
        { title: "Sovereign MCP Auditor: what would you like to report?", ignoreFocusOut: true }
      );
      return picked?.report;
    },
    ask: (prompt) => Promise.resolve(vscode.window.showInputBox({ prompt, ignoreFocusOut: true })),
    showDraft: async (markdown) => {
      const doc = await vscode.workspace.openTextDocument({ language: "markdown", content: markdown });
      await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false });
    },
    choose: async (message, actions) => vscode.window.showInformationMessage(message, ...actions),
    openExternal: async (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
    copy: async (text) => vscode.env.clipboard.writeText(text),
    notify: (message) => { void vscode.window.showInformationMessage(message); },
  };
}
