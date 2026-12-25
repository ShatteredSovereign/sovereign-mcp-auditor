/**
 * monitorController.ts — Sovereign MCP Auditor
 *
 * Owns the monitoring lifecycle: config discovery/rewriting, session journaling
 * and crash recovery, passive mode watching, static analysis, and egress alerts.
 */

import * as vscode from "vscode";
import * as path from "path";
import { lastConfigProblems, readAllMcpConfigs, workspaceRoot, type McpConfig } from "./configReader";
import { restoreSessionFile, rewriteForProxy, unwrapLeftovers, type RestoreOutcome, type RewriteResult } from "./configWriter";
import { alreadyConfirmed, describeRewrite, scopeSettingFrom, selectConfigs, type ScopeSelection } from "./monitoringScope";
import { isProcessAlive, journalPathFor, loadSessions, removeJournal, saveSession, withFile, type Session } from "./session";
import type { StaticAnalysisResult } from "./staticAnalyzer";
import { auditServer } from "./serverAudit";
import { createSourceScanner } from "./sourceScanner";
import { startEgressMonitoring, stopEgressMonitoring } from "./egressMonitor";
import { locateProxyScript } from "./proxyLocator";

export const STATE_MONITORING = "monitoring";
const STATE_CONFIRMED = "confirmedFiles";

/** Callbacks supplied by the extension host to react to monitor state changes. */
export interface MonitorCallbacks {
  readonly getIpcSocketPath: () => string;
  readonly onMonitoringStateChanged: () => void;
  readonly onStatusBarUpdate: () => void;
  readonly onStaticAnalysis: (serverName: string, result: StaticAnalysisResult) => void;
  /** Called once each time monitoring starts with at least one server (a completed audit). Not called for passive mode, a declined confirmation or a failed start. */
  readonly onAuditCompleted?: () => void;
}

/** Coordinates MCP config wrapping, session recovery, static analysis, and egress monitoring. */
export class MonitorController {
  private readonly backupDir: string;
  private readonly sessionsDir: string;
  private readonly workspaceState: vscode.Memento;
  private readonly callbacks: MonitorCallbacks;
  private session: Session | null = null;
  private isMonitoring = false;
  private isPassive = false;
  private configWatcher: vscode.FileSystemWatcher | undefined;
  private activeConfigs: McpConfig[] = [];
  private readonly staticResults = new Map<string, StaticAnalysisResult>();

  constructor(context: vscode.ExtensionContext, callbacks: MonitorCallbacks) {
    this.backupDir = path.join(context.globalStorageUri.fsPath, "backups");
    this.sessionsDir = path.join(context.globalStorageUri.fsPath, "sessions");
    this.workspaceState = context.workspaceState;
    this.callbacks = callbacks;
  }

  get monitoring(): boolean {
    return this.isMonitoring;
  }

  monitoredServerNames(): string[] {
    return this.activeConfigs.flatMap((c) => c.servers.map((s) => s.name));
  }

  staticAnalysisValues(): StaticAnalysisResult[] {
    return [...this.staticResults.values()];
  }

  /** Where a server comes from, to pair with its name in the tool-definition pin store. */
  endpointOf(server: string): string {
    for (const config of this.activeConfigs) {
      const entry = config.servers.find((s) => s.name === server);
      if (entry) return entry.url ?? [entry.command ?? "", ...(entry.args ?? [])].join(" ").trim();
    }
    return "";
  }

  /** Restore synchronously during deactivate(): the extension host may exit immediately. */
  restoreSync(): void {
    if (this.isMonitoring) this.restoreThisSession();
  }

  /** Restore the files of every journal whose window is no longer running. */
  async recoverEndedSessions(): Promise<void> {
    const recovered: RestoreOutcome[] = [];
    for (const { journalPath, session: ended } of loadSessions(this.sessionsDir)) {
      if (ended.pid !== process.pid && isProcessAlive(ended.pid)) continue;
      const owned = this.liveOwnerCheck();
      const outcomes = ended.files.map((file) => restoreSessionFile(file, owned));
      recovered.push(...outcomes.filter((o) => o.status !== "unchanged" && o.status !== "missing"));
      if (!outcomes.some((o) => o.status === "failed")) removeJournal(journalPath);
    }
    if (recovered.length === 0) return;
    void vscode.window.showWarningMessage(
      `Sovereign MCP Auditor: a window that was monitoring MCP servers ended without restoring its config files. ${this.summarizeRestore(recovered)}`
    );
  }

  async enable(context: vscode.ExtensionContext): Promise<void> {
    if (this.isMonitoring && !this.isPassive) return;
    const settings = vscode.workspace.getConfiguration("sovereign-mcp-auditor");
    const selection = selectConfigs(readAllMcpConfigs(), scopeSettingFrom(settings.get("configScope")));
    reportConfigProblems();
    const configs = [...selection.selected];

    if (configs.length === 0) {
      this.enterPassiveMode(context, selection);
      return;
    }

    const proxy = locateProxyScript(context.extensionPath);
    if (!proxy.found) {
      vscode.window.showErrorMessage(`Sovereign MCP Auditor: ${proxy.reason}`);
      return;
    }
    if (!(await this.confirmRewrite(context, settings, selection, configs))) return;

    const results = await this.rewriteAllConfigs(configs, proxy.path);
    if (!this.applyRewriteResults(configs, results)) return;

    await context.workspaceState.update(STATE_MONITORING, true);
    this.callbacks.onMonitoringStateChanged();
    this.callbacks.onStatusBarUpdate();
    this.startAnalysisAndEgress(settings, configs);
    this.callbacks.onAuditCompleted?.();
    vscode.window.showInformationMessage(
      `Sovereign MCP Auditor: Monitoring ${this.monitoredServerNames().length} server(s). Restart your AI tool for changes to take effect.`,
      "OK"
    );
  }

  async disable(): Promise<void> {
    if (!this.isMonitoring) return;
    stopEgressMonitoring();
    const outcomes = this.restoreThisSession();

    this.isMonitoring = false;
    this.isPassive = false;
    this.activeConfigs = [];
    await this.workspaceState.update(STATE_MONITORING, false);

    this.callbacks.onMonitoringStateChanged();
    this.callbacks.onStatusBarUpdate();

    if (outcomes.some((o) => o.status === "failed" || o.status === "unwrapped")) {
      vscode.window.showWarningMessage(`Sovereign MCP Auditor: Monitoring disabled. ${this.summarizeRestore(outcomes)}`);
    } else {
      vscode.window.showInformationMessage("Sovereign MCP Auditor: Monitoring disabled. Original configs restored.");
    }
  }

  private enterPassiveMode(context: vscode.ExtensionContext, selection: ScopeSelection): void {
    this.isMonitoring = true;
    this.isPassive = true;
    this.callbacks.onStatusBarUpdate();
    this.callbacks.onMonitoringStateChanged();
    this.startOutputChannelWatching(context);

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
  }

  private startOutputChannelWatching(context: vscode.ExtensionContext): void {
    if (this.configWatcher) return;
    const mcpWatcher = vscode.workspace.createFileSystemWatcher("**/{.cursor,.vscode}/mcp.json");
    this.configWatcher = mcpWatcher;
    mcpWatcher.onDidCreate(() => {
      if (!this.isPassive) return;
      vscode.window.showInformationMessage(
        "Sovereign MCP Auditor: Detected new MCP config! Enable monitoring to start auditing.",
        "Enable Monitoring"
      ).then((choice) => {
        if (choice === "Enable Monitoring") {
          vscode.commands.executeCommand("sovereign-mcp-auditor.enableMonitoring");
        }
      });
    });
    context.subscriptions.push(mcpWatcher);
    this.callbacks.onMonitoringStateChanged();
  }

  private async confirmRewrite(
    context: vscode.ExtensionContext,
    settings: vscode.WorkspaceConfiguration,
    selection: ScopeSelection,
    configs: readonly McpConfig[],
  ): Promise<boolean> {
    const confirmed = context.workspaceState.get<string[]>(STATE_CONFIRMED, []);
    if (!settings.get<boolean>("confirmBeforeRewrite", true) || alreadyConfirmed(selection, confirmed)) {
      return true;
    }
    const choice = await vscode.window.showWarningMessage(
      `Sovereign MCP Auditor will rewrite ${configs.length} MCP config file(s) while monitoring is on.`,
      { modal: true, detail: describeRewrite(selection) },
      "Rewrite and Monitor"
    );
    if (choice !== "Rewrite and Monitor") return false;
    await context.workspaceState.update(STATE_CONFIRMED, configs.map((c) => c.filePath));
    return true;
  }

  private async rewriteAllConfigs(configs: readonly McpConfig[], proxyScriptPath: string): Promise<RewriteResult[]> {
    const ipcSocketPath = this.callbacks.getIpcSocketPath();
    const proxyConfig = { proxyScriptPath, ipcSocketPath };
    this.session = this.session ?? {
      version: 1,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      ipcPath: ipcSocketPath,
      files: [],
    };
    saveSession(this.sessionsDir, this.session);

    const results: RewriteResult[] = [];
    for (const config of configs) {
      const result = await rewriteForProxy(config, proxyConfig, this.backupDir);
      results.push(result);
      if (result.success && result.writtenHash) {
        this.session = withFile(this.session, {
          path: config.filePath,
          source: config.source,
          ...(result.backupPath !== undefined ? { backupPath: result.backupPath } : {}),
          writtenHash: result.writtenHash,
        });
        saveSession(this.sessionsDir, this.session);
      }
    }
    return results;
  }

  private applyRewriteResults(configs: readonly McpConfig[], results: readonly RewriteResult[]): boolean {
    const successful = results.filter((r) => r.success);
    const failed = results.filter((r) => !r.success);
    if (successful.length === 0) {
      removeJournal(journalPathFor(this.sessionsDir, process.pid));
      this.session = null;
      vscode.window.showErrorMessage(`Failed to enable MCP monitoring: ${failed[0]?.error || "Unknown error"}`);
      return false;
    }
    if (failed.length > 0) {
      vscode.window.showWarningMessage(
        `MCP monitoring enabled for ${successful.length} config(s). ${failed.length} config(s) failed: ${failed.map((f) => f.error).join("; ")}`
      );
    }
    this.isMonitoring = true;
    this.isPassive = false;
    this.activeConfigs = configs.filter((_, i) => results[i]?.success === true);
    return true;
  }

  private startAnalysisAndEgress(settings: vscode.WorkspaceConfiguration, configs: readonly McpConfig[]): void {
    if (settings.get<boolean>("staticAnalysisEnabled", true)) {
      void this.runStaticAnalysis(configs);
    }
    if (settings.get<boolean>("egressMonitorEnabled", true)) {
      startEgressMonitoring((event) => notifyEgressEvent(event));
    }
  }

  private async runStaticAnalysis(configs: readonly McpConfig[]): Promise<void> {
    const root = workspaceRoot();
    const context = { ...(root !== undefined ? { workspaceRoot: root } : {}), platform: process.platform };
    const scanner = createSourceScanner();
    try {
      for (const config of configs) {
        await this.scanConfigServers(config, context, scanner);
      }
    } finally {
      await scanner.close();
    }
  }

  private async scanConfigServers(config: McpConfig, context: { workspaceRoot?: string; platform: NodeJS.Platform }, scanner: ReturnType<typeof createSourceScanner>): Promise<void> {
    for (const server of config.servers) {
      if (server.transport !== "stdio" || !server.command) continue;
      this.reportStaticAnalysis(server.name, await auditServer(server, config.scope, context, scanner));
    }
  }

  private reportStaticAnalysis(serverName: string, result: StaticAnalysisResult): void {
    this.staticResults.set(serverName, result);
    this.callbacks.onStaticAnalysis(serverName, result);
    if (result.riskLevel !== "critical" && result.riskLevel !== "high") return;
    void vscode.window
      .showWarningMessage(`Static Analysis — ${serverName}: ${result.summary}`, "View Report", "Dismiss")
      .then((action) => {
        if (action === "View Report") void vscode.commands.executeCommand("sovereign-mcp-auditor.panel.focus");
      });
  }

  private liveOwnerCheck(): (ipc: string | undefined) => boolean {
    const live = new Set(
      loadSessions(this.sessionsDir)
        .filter(({ session: other }) => other.pid !== process.pid && isProcessAlive(other.pid))
        .map(({ session: other }) => other.ipcPath)
    );
    return (ipc) => ipc !== undefined && live.has(ipc);
  }

  private restoreThisSession(): RestoreOutcome[] {
    const owned = this.liveOwnerCheck();
    const outcomes = (this.session?.files ?? []).map((file) => restoreSessionFile(file, owned));
    const handled = new Set(outcomes.map((o) => o.path));
    const scope = scopeSettingFrom(vscode.workspace.getConfiguration("sovereign-mcp-auditor").get("configScope"));
    for (const config of selectConfigs(readAllMcpConfigs(), scope).selected) {
      if (!handled.has(config.filePath)) outcomes.push(unwrapLeftovers(config, owned));
    }
    if (!outcomes.some((o) => o.status === "failed")) {
      removeJournal(journalPathFor(this.sessionsDir, process.pid));
      this.session = null;
    }
    return outcomes.filter((o) => o.status !== "unchanged");
  }

  private summarizeRestore(outcomes: readonly RestoreOutcome[]): string {
    const names = (status: RestoreOutcome["status"]) => outcomes.filter((o) => o.status === status).map((o) => o.path);
    const parts: string[] = [];
    const restored = names("restored");
    const unwrapped = names("unwrapped");
    const failed = outcomes.filter((o) => o.status === "failed");
    if (restored.length > 0) parts.push(`Restored from backup: ${restored.join(", ")}.`);
    if (unwrapped.length > 0) parts.push(`Edited since monitoring started, so the proxy entries were removed and your edits kept: ${unwrapped.join(", ")}.`);
    if (failed.length > 0) parts.push(`Could not restore: ${failed.map((o) => `${o.path} (${o.detail ?? "unknown error"})`).join(", ")}; backups are in ${this.backupDir}.`);
    return parts.join(" ");
  }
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

function notifyEgressEvent(event: { serverName: string; viaChild?: boolean; pid: number; remoteAddress: string; remotePort: number; reason?: string; monitorUnavailable?: boolean }): void {
  const child = event.viaChild ? ` (child process ${event.pid})` : "";
  // An unreadable connection table is reported too, so silence is never mistaken for "no outbound connections".
  const msg = event.monitorUnavailable ? `Sovereign MCP Auditor: ${event.reason ?? "egress monitor could not read the connection table"}` : `⚠️ MCP Auditor: ${event.serverName}${child} connected to external address ${event.remoteAddress}:${event.remotePort}`;
  void vscode.window.showWarningMessage(msg, ...(event.monitorUnavailable ? [] : ["View Details"])).then((choice) => {
    if (choice === "View Details") void vscode.commands.executeCommand("sovereign-mcp-auditor.panel.focus");
  });
}
