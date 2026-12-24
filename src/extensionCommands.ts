/**
 * extensionCommands.ts — Sovereign MCP Auditor
 *
 * Inspector webview host, status bar, audit-log / report-issue commands, and
 * integrity watchers wired into VS Code during extension activation.
 */

import * as vscode from "vscode";
import { AuditorPanel } from "./auditorPanel";
import { globalTrafficLog } from "./trafficLog";
import type { StaticAnalysisResult } from "./staticAnalyzer";
import type { MonitorController } from "./monitorController";

const STATUS_BAR_PRIORITY = 90;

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

    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, STATUS_BAR_PRIORITY);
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

