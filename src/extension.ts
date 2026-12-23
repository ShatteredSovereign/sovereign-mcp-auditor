/**
 * extension.ts — Sovereign MCP Auditor
 *
 * VS Code extension activation. Wires all modules together.
 */

import * as vscode from "vscode";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { AuditorPanel } from "./auditorPanel";
import { lastConfigProblems, readAllMcpConfigs, setEditorUserDir, workspaceRoot, McpConfig } from "./configReader";
import { restoreSessionFile, rewriteForProxy, unwrapLeftovers, type RestoreOutcome, type RewriteResult } from "./configWriter";
import { alreadyConfirmed, describeRewrite, scopeSettingFrom, selectConfigs } from "./monitoringScope";
import { isProcessAlive, journalPathFor, loadSessions, removeJournal, saveSession, withFile, type Session } from "./session";
import { globalTrafficLog, TrafficLog } from "./trafficLog";
import type { StaticAnalysisResult } from "./staticAnalyzer";
import { auditServer } from "./serverAudit";
import { createSourceScanner } from "./sourceScanner";
import { startEgressMonitoring, stopEgressMonitoring, registerServerPid } from "./egressMonitor";
import { locateProxyScript } from "./proxyLocator";
import { parseProxyMessage, type ProxyMessage } from "./proxyMessages";
import { ipcPathFor, isNamedPipe } from "./ipcPath";
import { createLineReader } from "./lineReader";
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
import { reportIssue } from "./reportIssue";
import type { ReportIssueUi } from "./reportIssue";

/** The editor calls behind Report a Bug or Request a Feature (the flow itself is in reportIssue.ts). */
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
    notify: (message) => {
      void vscode.window.showInformationMessage(message);
    },
  };
}

// ── IPC server for proxy processes ───────────────────────────────────────────
let ipcServer: net.Server | null = null;
let ipcSocketPath: string = "";
/** Directory holding config backups. Lives in VS Code's per-extension storage, outside any workspace. */
let backupDir = "";
/** Directory holding session journals (see session.ts), next to the backups. */
let sessionsDir = "";
/** What this window has rewritten while monitoring is on. */
let session: Session | null = null;
/** Per-workspace memory (VS Code's storage, not a file in the workspace). */
let workspaceState: vscode.Memento | undefined;
const STATE_MONITORING = "monitoring";
const STATE_CONFIRMED = "confirmedFiles";

// ── State ─────────────────────────────────────────────────────────────────────
let auditorPanel: AuditorPanel | null = null;
/** The inspector opened in an editor tab by the openPanel command, if any. */
let editorPanel: vscode.WebviewPanel | undefined;
let isMonitoring = false;
/**
 * Monitoring is on but no MCP config was in scope, so nothing was rewritten.
 * Enable Monitoring must still work from here (it picks up configs added
 * since), and a config that appears is offered for monitoring.
 */
let isPassive = false;
/** Watches for a new MCP config while passive; created once per window. */
let configWatcher: vscode.FileSystemWatcher | undefined;
let activeConfigs: McpConfig[] = [];
/** Latest static analysis result per server, replayed to inspectors that open later. */
const staticResults = new Map<string, StaticAnalysisResult>();
let statusBarItem: vscode.StatusBarItem | null = null;

/**
 * The command line a monitored server is launched with, or "" when it is not
 * in the active configs. Workspace configs come first, matching the order the
 * proxy entries were written in.
 */
function endpointOf(server: string): string {
  const entry = activeConfigs.flatMap((c) => c.servers).find((s) => s.name === server);
  if (!entry) return "";
  return entry.url ?? JSON.stringify([entry.command ?? "", ...(entry.args ?? [])]);
}

/** Names of the stdio servers currently routed through the proxy. */
function monitoredServerNames(): string[] {
  return activeConfigs.flatMap((c) => c.servers.filter((s) => s.transport === "stdio").map((s) => s.name));
}

function restoreErrorCard(err: unknown): string {
  const message = String(err).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!DOCTYPE html><html><body style="background:#1a1a2e;color:#e0e0e0;font-family:sans-serif;padding:32px;"><h2>Panel failed to restore</h2><p>${message}</p></body></html>`;
}

/** Surface an unexpected failure to the user instead of swallowing it. */
function reportFailure(err: unknown): void {
  const detail = err instanceof Error ? err.message : String(err);
  void vscode.window.showErrorMessage(`Sovereign MCP Auditor: ${detail}`);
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

export function activate(context: vscode.ExtensionContext): void {
  backupDir = path.join(context.globalStorageUri.fsPath, "backups");
  sessionsDir = path.join(context.globalStorageUri.fsPath, "sessions");
  workspaceState = context.workspaceState;
  // globalStorage is <User>/globalStorage/<extension id>: this editor's own user directory.
  setEditorUserDir(path.dirname(path.dirname(context.globalStorageUri.fsPath)));

  // Determine IPC path
  ipcSocketPath = ipcPathFor({ platform: process.platform, pid: process.pid, tmpdir: os.tmpdir() });

  // Start IPC server for proxy processes
  startIpcServer(context);

  auditorPanel = new AuditorPanel(context.extensionUri, () => ({
    entries: globalTrafficLog.getAll(),
    stats: globalTrafficLog.getServerStats(),
    monitoring: isMonitoring,
    servers: monitoredServerNames(),
    staticAnalysis: [...staticResults.values()],
  }));

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      AuditorPanel.viewType,
      auditorPanel,
      { webviewOptions: { retainContextWhenHidden: true } }
    )
  );

  // Status bar item
  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    90
  );
  statusBarItem.command = "sovereign-mcp-auditor.openPanel";
  statusBarItem.tooltip = "MCP Auditor — opens beside chat (won't displace it)";
  context.subscriptions.push(statusBarItem);
  updateStatusBar();

  // Register commands
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer("sovereign-mcp-auditor.inspector", {
      async deserializeWebviewPanel(panel) {
        try {
          attachEditorPanel(context, panel);
        } catch (err) {
          panel.webview.html = restoreErrorCard(err);
        }
      },
    }),
    vscode.commands.registerCommand("sovereign-mcp-auditor.openPanel", () => {
      // An editor tab beside the current one, so it never displaces a chat view.
      if (editorPanel) {
        editorPanel.reveal(vscode.ViewColumn.Beside);
        return;
      }
      attachEditorPanel(
        context,
        vscode.window.createWebviewPanel(
          "sovereign-mcp-auditor.inspector",
          "MCP Traffic Inspector",
          vscode.ViewColumn.Beside,
          {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [context.extensionUri],
          }
        )
      );
    }),

    vscode.commands.registerCommand(
      "sovereign-mcp-auditor.enableMonitoring",
      async () => enableMonitoring(context)
    ),

    vscode.commands.registerCommand(
      "sovereign-mcp-auditor.disableMonitoring",
      async () => disableMonitoring()
    ),

    vscode.commands.registerCommand("sovereign-mcp-auditor.clearTraffic", () => {
      globalTrafficLog.clear();
      auditorPanel?.clear();
      broadcast({ type: "clear" });
      updateStatusBar();
    })
  );

  // Put back files a window that ended without cleaning up left rewritten, then
  // resume monitoring if it was on in this workspace (or the user setting asks).
  void (async () => {
    await recoverEndedSessions();
    const config = vscode.workspace.getConfiguration("sovereign-mcp-auditor");
    if (config.get<boolean>("enabled", false) || context.workspaceState.get<boolean>(STATE_MONITORING, false)) {
      await enableMonitoring(context);
    }
  })().catch(reportFailure);

  // Integrity checks on what servers tell the client. They read the traffic log
  // and only warn; nothing here can change what is forwarded.
  const docs = registerReadOnlyDocs(context);
  const catalog = new ToolCatalog();
  const auditLogDir = path.join(context.globalStorageUri.fsPath, "audit-logs");
  const auditWarning = (message: string) => { void vscode.window.showWarningMessage(message); };
  const auditLog = new PersistentAuditLog({
    ...readAuditLogSettings(auditLogDir, auditWarning),
    onWarning: auditWarning,
  });
  const pinReview = new PinReview(new DefinitionPins(context.globalState), docs, endpointOf, (server) => {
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
  });
  const lintReport = new LintReport(() => catalog.listings(), docs);
  const uiResources = new UiResources();
  const uiReport = new UiResourceReport(uiResources, () => catalog.listings(), docs);
  // Credentials in tools/call arguments: warn only, the call is already sent.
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

  // Traffic log listener — push updates to panel and status bar
  globalTrafficLog.onChange((entry) => {
    auditorPanel?.update(entry);
    // Update stats after every 5 entries
    if (globalTrafficLog.size % 5 === 0) {
      publishStats();
    }
    updateStatusBar();
  });

  context.subscriptions.push({
    dispose: () => {
      ipcServer?.close();
      statusBarItem?.dispose();
    },
  });
}

/**
 * Render the inspector in an editor-tab panel and wire it up: the page asks
 * for a snapshot when it loads, its buttons reach the extension, and new
 * traffic is pushed to it. Used for new panels and for panels VS Code restores
 * after a reload.
 */
function attachEditorPanel(context: vscode.ExtensionContext, panel: vscode.WebviewPanel): void {
  if (!auditorPanel) throw new Error("The auditor is not active.");
  const inspector = auditorPanel;
  editorPanel = panel;
  panel.webview.options = { enableScripts: true, localResourceRoots: [context.extensionUri] };

  const messages = panel.webview.onDidReceiveMessage((msg: { command?: string }) => {
    switch (msg.command) {
      case "ready":
        inspector.sendSnapshot(panel.webview);
        break;
      case "clear":
        void vscode.commands.executeCommand("sovereign-mcp-auditor.clearTraffic");
        break;
      case "enable-monitoring":
        enableMonitoring(context).catch(reportFailure);
        break;
      case "disable-monitoring":
        disableMonitoring().catch(reportFailure);
        break;
    }
  });
  const traffic = globalTrafficLog.onChange((entry) => {
    void panel.webview.postMessage({ type: "update-traffic", entry });
  });
  panel.onDidDispose(() => {
    if (editorPanel === panel) editorPanel = undefined;
    messages.dispose();
    traffic.dispose();
  });
  // Set last: the page posts "ready" as soon as it runs.
  panel.webview.html = inspector.getHtmlForEditorTab(panel.webview);
}

/** Send a message to the editor-tab inspector, if open. The sidebar view is updated through {@link AuditorPanel}. */
function broadcast(message: Record<string, unknown>): void {
  void editorPanel?.webview.postMessage(message);
}

/** Push per-server health to every open inspector. */
function publishStats(): void {
  const stats = globalTrafficLog.getServerStats();
  auditorPanel?.updateStats(stats);
  broadcast({ type: "update-stats", stats });
}

/** Push the monitoring state, and the monitored server names, to every open inspector. */
function publishMonitoringState(): void {
  const servers = isMonitoring ? monitoredServerNames() : [];
  auditorPanel?.setMonitoringState(isMonitoring, servers);
  broadcast({ type: "monitoring-state", enabled: isMonitoring, servers });
}

export function deactivate(): void {
  ipcServer?.close();
  // Restore synchronously: the extension host may exit as soon as this returns.
  // If it is killed before this runs, the next window recovers from the journal.
  // The workspace's "monitoring" memory is kept, so a reload resumes.
  if (isMonitoring) restoreThisSession();
}

/** True when a proxy entry reporting to `ipc` belongs to another window that is still running. */
function liveOwnerCheck(): (ipc: string | undefined) => boolean {
  const live = new Set(
    loadSessions(sessionsDir)
      .filter(({ session: other }) => other.pid !== process.pid && isProcessAlive(other.pid))
      .map(({ session: other }) => other.ipcPath)
  );
  return (ipc) => ipc !== undefined && live.has(ipc);
}

/**
 * Put back every file this window rewrote, then unwrap proxy entries that no
 * running window owns in the files in scope (left by a crash before the journal
 * was written, or by 0.1.x). The journal is removed once nothing failed.
 */
function restoreThisSession(): RestoreOutcome[] {
  const owned = liveOwnerCheck();
  const outcomes = (session?.files ?? []).map((file) => restoreSessionFile(file, owned));
  const handled = new Set(outcomes.map((o) => o.path));
  const scope = scopeSettingFrom(vscode.workspace.getConfiguration("sovereign-mcp-auditor").get("configScope"));
  for (const config of selectConfigs(readAllMcpConfigs(), scope).selected) {
    if (!handled.has(config.filePath)) outcomes.push(unwrapLeftovers(config, owned));
  }
  if (!outcomes.some((o) => o.status === "failed")) {
    removeJournal(journalPathFor(sessionsDir, process.pid));
    session = null;
  }
  return outcomes.filter((o) => o.status !== "unchanged");
}

/** Restore the files of every journal whose window is no longer running. */
async function recoverEndedSessions(): Promise<void> {
  const recovered: RestoreOutcome[] = [];
  for (const { journalPath, session: ended } of loadSessions(sessionsDir)) {
    if (ended.pid !== process.pid && isProcessAlive(ended.pid)) continue;
    const owned = liveOwnerCheck();
    const outcomes = ended.files.map((file) => restoreSessionFile(file, owned));
    recovered.push(...outcomes.filter((o) => o.status !== "unchanged" && o.status !== "missing"));
    if (!outcomes.some((o) => o.status === "failed")) removeJournal(journalPath);
  }
  if (recovered.length === 0) return;
  void vscode.window.showWarningMessage(
    `Sovereign MCP Auditor: a window that was monitoring MCP servers ended without restoring its config files. ${summarizeRestore(recovered)}`
  );
}

/** One sentence per kind of outcome, naming the files. */
function summarizeRestore(outcomes: readonly RestoreOutcome[]): string {
  const names = (status: RestoreOutcome["status"]) => outcomes.filter((o) => o.status === status).map((o) => o.path);
  const parts: string[] = [];
  const restored = names("restored");
  const unwrapped = names("unwrapped");
  const failed = outcomes.filter((o) => o.status === "failed");
  if (restored.length > 0) parts.push(`Restored from backup: ${restored.join(", ")}.`);
  if (unwrapped.length > 0) parts.push(`Edited since monitoring started, so the proxy entries were removed and your edits kept: ${unwrapped.join(", ")}.`);
  if (failed.length > 0) parts.push(`Could not restore: ${failed.map((o) => `${o.path} (${o.detail ?? "unknown error"})`).join(", ")}; backups are in ${backupDir}.`);
  return parts.join(" ");
}

// ── Monitoring control ────────────────────────────────────────────────────────

// ── Passive mode — no MCP servers configured yet ─────────────────────────────

/** Watch for an MCP config being created, and offer to enable monitoring when one appears. */
function startOutputChannelWatching(context: vscode.ExtensionContext): void {
  // Offer to enable monitoring when a Cursor MCP config appears
  if (configWatcher) return;
  const mcpWatcher = vscode.workspace.createFileSystemWatcher("**/{.cursor,.vscode}/mcp.json");
  configWatcher = mcpWatcher;
  mcpWatcher.onDidCreate(() => {
    // Only while passive: the window is "monitoring" but has nothing rewritten yet.
    if (isPassive) {
      vscode.window.showInformationMessage(
        "Sovereign MCP Auditor: Detected new MCP config! Enable monitoring to start auditing.",
        "Enable Monitoring"
      ).then((choice) => {
        if (choice === "Enable Monitoring") {
          vscode.commands.executeCommand("sovereign-mcp-auditor.enableMonitoring");
        }
      });
    }
  });
  context.subscriptions.push(mcpWatcher);

  // The panel shows its passive state from the monitoring flag; nothing is added to the traffic log.
  publishMonitoringState();
}

async function enableMonitoring(context: vscode.ExtensionContext): Promise<void> {
  // Passive mode has rewritten nothing, so enabling again must look for configs added since.
  if (isMonitoring && !isPassive) return;

  const auditorSettings = vscode.workspace.getConfiguration("sovereign-mcp-auditor");
  const selection = selectConfigs(readAllMcpConfigs(), scopeSettingFrom(auditorSettings.get("configScope")));
  reportConfigProblems();
  const configs = [...selection.selected];

  if (configs.length === 0) {
    // No MCP servers in scope: enter passive monitoring mode instead of erroring
    isMonitoring = true;
    isPassive = true;
    updateStatusBar();
    publishMonitoringState();
    startOutputChannelWatching(context);

    const skipped = selection.skippedGlobal.length > 0
      ? ` User-level configs with servers were found but are not rewritten by default (${selection.skippedGlobal.map((c) => c.filePath).join(", ")}); set sovereign-mcp-auditor.configScope to "workspaceAndGlobal" to include them.`
      : "";
    vscode.window.showInformationMessage(
      `Sovereign MCP Auditor: No MCP servers configured in this workspace yet. Running in passive mode. Add servers to .cursor/mcp.json or .vscode/mcp.json to inspect their traffic.${skipped}`,
      "How to add MCP servers"
    ).then((choice) => {
      if (choice === "How to add MCP servers") {
        vscode.env.openExternal(vscode.Uri.parse("https://code.visualstudio.com/docs/copilot/customization/mcp-servers"));
      }
    });
    return;
  }

  const proxy = locateProxyScript(context.extensionPath);
  if (!proxy.found) {
    vscode.window.showErrorMessage(`Sovereign MCP Auditor: ${proxy.reason}`);
    return;
  }
  const proxyConfig = { proxyScriptPath: proxy.path, ipcSocketPath };

  // Say exactly which files will change before changing any.
  const confirmed = context.workspaceState.get<string[]>(STATE_CONFIRMED, []);
  if (auditorSettings.get<boolean>("confirmBeforeRewrite", true) && !alreadyConfirmed(selection, confirmed)) {
    const choice = await vscode.window.showWarningMessage(
      `Sovereign MCP Auditor will rewrite ${configs.length} MCP config file(s) while monitoring is on.`,
      { modal: true, detail: describeRewrite(selection) },
      "Rewrite and Monitor"
    );
    if (choice !== "Rewrite and Monitor") return;
    await context.workspaceState.update(STATE_CONFIRMED, configs.map((c) => c.filePath));
  }

  // The journal exists before the first file changes, and is updated after each one.
  session = session ?? { version: 1, pid: process.pid, startedAt: new Date().toISOString(), ipcPath: ipcSocketPath, files: [] };
  saveSession(sessionsDir, session);
  const results: RewriteResult[] = [];
  for (const config of configs) {
    const result = await rewriteForProxy(config, proxyConfig, backupDir);
    results.push(result);
    if (result.success && result.writtenHash) {
      session = withFile(session, { path: config.filePath, source: config.source, backupPath: result.backupPath, writtenHash: result.writtenHash });
      saveSession(sessionsDir, session);
    }
  }

  const successful = results.filter((r) => r.success);
  const failed = results.filter((r) => !r.success);

  if (successful.length === 0) {
    removeJournal(journalPathFor(sessionsDir, process.pid));
    session = null;
    vscode.window.showErrorMessage(
      `Failed to enable MCP monitoring: ${failed[0]?.error || "Unknown error"}`
    );
    return;
  }

  if (failed.length > 0) {
    vscode.window.showWarningMessage(
      `MCP monitoring enabled for ${successful.length} config(s). ${failed.length} config(s) failed: ${failed.map((f) => f.error).join("; ")}`
    );
  }

  isMonitoring = true;
  isPassive = false;
  activeConfigs = configs.filter((_, i) => results[i].success);
  await context.workspaceState.update(STATE_MONITORING, true);

  const serverNames = monitoredServerNames();
  publishMonitoringState();
  updateStatusBar();

  // ── Static analysis ───────────────────────────────────────────────────────
  if (auditorSettings.get<boolean>("staticAnalysisEnabled", true)) {
    void runStaticAnalysis(configs);
  }

  // ── Egress monitoring ─────────────────────────────────────────────────────
  if (auditorSettings.get<boolean>("egressMonitorEnabled", true)) {
    startEgressMonitoring((event) => {
      vscode.window.showWarningMessage(
        `⚠️ MCP Auditor: ${event.serverName}${event.viaChild ? ` (child process ${event.pid})` : ""} connected to external address ${event.remoteAddress}:${event.remotePort}`,
        "View Details"
      ).then((choice) => {
        if (choice === "View Details") {
          vscode.commands.executeCommand("sovereign-mcp-auditor.panel.focus");
        }
      });
    });
  }

  vscode.window.showInformationMessage(
    `Sovereign MCP Auditor: Monitoring ${serverNames.length} server(s). Restart your AI tool for changes to take effect.`,
    "OK"
  );
}

/** Tell the user about config files that exist but could not be read, so a skipped file is never silent. */
function reportConfigProblems(): void {
  const problems = lastConfigProblems();
  if (problems.length === 0) return;
  const list = problems.map((p) => `${p.filePath} (${p.reason})`).join("; ");
  void vscode.window.showWarningMessage(
    `Sovereign MCP Auditor: skipped ${problems.length} MCP config file(s) it could not read, and left them unchanged: ${list}`
  );
}

/**
 * Scan each local server's source in a worker thread (sourceScanner.ts), so a
 * huge or hostile source cannot freeze the extension host, and show the results
 * as they arrive.
 */
async function runStaticAnalysis(configs: McpConfig[]): Promise<void> {
  const context = { workspaceRoot: workspaceRoot(), platform: process.platform };
  const scanner = createSourceScanner();
  try {
    for (const config of configs) for (const server of config.servers) {
      if (server.transport !== "stdio" || !server.command) continue;
      reportStaticAnalysis(server.name, await auditServer(server, config.scope, context, scanner));
    }
  } finally {
    await scanner.close();
  }
}

/** Show one server's scan in the inspectors, and warn about critical or high findings without holding up the next scan. */
function reportStaticAnalysis(serverName: string, result: StaticAnalysisResult): void {
  staticResults.set(serverName, result);
  auditorPanel?.updateStaticAnalysis(serverName, result);
  broadcast({ type: "static-analysis", serverName, result });
  if (result.riskLevel !== "critical" && result.riskLevel !== "high") return;
  void vscode.window
    .showWarningMessage(`Static Analysis — ${serverName}: ${result.summary}`, "View Report", "Dismiss")
    .then((action) => {
      if (action === "View Report") void vscode.commands.executeCommand("sovereign-mcp-auditor.panel.focus");
    });
}

async function disableMonitoring(): Promise<void> {
  if (!isMonitoring) return;

  // Stop egress monitoring
  stopEgressMonitoring();

  const outcomes = restoreThisSession();

  isMonitoring = false;
  isPassive = false;
  activeConfigs = [];
  await workspaceState?.update(STATE_MONITORING, false);

  publishMonitoringState();
  updateStatusBar();

  if (outcomes.some((o) => o.status === "failed" || o.status === "unwrapped")) {
    vscode.window.showWarningMessage(`Sovereign MCP Auditor: Monitoring disabled. ${summarizeRestore(outcomes)}`);
  } else {
    vscode.window.showInformationMessage(
      "Sovereign MCP Auditor: Monitoring disabled. Original configs restored."
    );
  }
}

// ── IPC Server ────────────────────────────────────────────────────────────────

function startIpcServer(context: vscode.ExtensionContext): void {
  // Clean up any stale socket left by a crashed session (named pipes vanish with their process)
  if (!isNamedPipe(ipcSocketPath) && fs.existsSync(ipcSocketPath)) {
    try { fs.unlinkSync(ipcSocketPath); } catch { /* the listen below reports a real conflict */ }
  }

  ipcServer = net.createServer((socket) => {
    const readLines = createLineReader((line) => {
      const message = parseProxyMessage(line);
      if (!message) return;
      // One bad message must not stop the rest of this chunk from being logged.
      try {
        handleProxyMessage(message);
      } catch (err) {
        console.error("[sovereign-mcp-auditor] could not log a proxy message:", err);
      }
    });
    socket.on("data", readLines);
    socket.on("error", () => {
      // Client disconnected unexpectedly
    });
  });

  ipcServer.listen(ipcSocketPath, () => {
    // IPC server ready
  });

  ipcServer.on("error", (err) => {
    // If socket already in use, try different path
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      ipcSocketPath = ipcPathFor({ platform: process.platform, pid: process.pid, tmpdir: os.tmpdir() });
      ipcServer?.listen(ipcSocketPath);
    }
  });

  context.subscriptions.push({
    dispose: () => {
      ipcServer?.close();
      if (!isNamedPipe(ipcSocketPath)) {
        try { fs.unlinkSync(ipcSocketPath); } catch { /* already removed */ }
      }
    },
  });
}

/** Apply one validated proxy message to the traffic log and the panel. */
function handleProxyMessage(message: ProxyMessage): void {
  switch (message.type) {
    case "request":
      globalTrafficLog.add({
        id: message.entryId,
        timestamp: message.timestamp,
        server: message.server,
        method: message.method,
        initiator: message.initiator,
        params: message.params,
        status: "pending",
        requestRaw: message.requestRaw,
      });
      break;

    case "notification":
      globalTrafficLog.add({
        id: TrafficLog.generateId(),
        timestamp: message.timestamp,
        server: message.server,
        method: message.method,
        initiator: message.initiator,
        params: message.params,
        status: "success", // notifications have no response
        latencyMs: 0,
        requestRaw: message.requestRaw,
        responseRaw: "(notification — no response)",
      });
      break;

    case "response":
      handleResponse(message);
      break;

    case "proxy-started":
      if (message.childPid !== undefined) registerServerPid(message.server, message.childPid);
      vscode.window.setStatusBarMessage(`MCP Auditor: Proxy active for ${message.server}`, 3000);
      break;

    case "server-error":
      vscode.window.showWarningMessage(
        `MCP Auditor: ${message.server} server failed to start — ${message.error}`
      );
      break;
  }

  publishStats();
}

/** Complete a pending entry with the server's response. */
function handleResponse(message: Extract<ProxyMessage, { type: "response" }>): void {
  globalTrafficLog.update(message.entryId, {
    result: message.result,
    error: message.error
      ? { code: message.error.code ?? 0, message: message.error.message ?? "Unknown error" }
      : undefined,
    status: message.status,
    latencyMs: message.latencyMs,
    responseRaw: message.responseRaw,
  });
}

// ── Status bar ────────────────────────────────────────────────────────────────

function updateStatusBar(): void {
  if (!statusBarItem) return;

  const stats = globalTrafficLog.getServerStats();
  const errorServers = stats.filter((s) => s.successRate < 0.5 && s.totalCalls > 2);
  const totalCalls = stats.reduce((s, st) => s + st.totalCalls, 0);

  if (!isMonitoring) {
    statusBarItem.text = "$(radio-tower) MCP";
    statusBarItem.tooltip = "Sovereign MCP Auditor — click to open";
    statusBarItem.backgroundColor = undefined;
  } else if (errorServers.length > 0) {
    statusBarItem.text = `$(warning) MCP ${errorServers.length} err`;
    statusBarItem.backgroundColor = new vscode.ThemeColor(
      "statusBarItem.warningBackground"
    );
  } else {
    statusBarItem.text = `$(radio-tower) MCP ${totalCalls}`;
    statusBarItem.backgroundColor = undefined;
  }

  statusBarItem.show();
}
