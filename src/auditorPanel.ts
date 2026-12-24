/**
 * @file auditorPanel.ts
 * @description WebviewViewProvider that renders the MCP traffic inspector:
 * server health, the live traffic log, and per-call request/response detail.
 *
 * The page itself (markup, styles, script) is in media/panel/ and is filled in
 * by panelHtml.ts; this class wires it to VS Code and posts it state. The
 * page's script HTML-escapes everything that came from MCP traffic (server,
 * method, ids, payloads) before inserting it.
 */

import * as vscode from "vscode";
import { fillPanelTemplate, PANEL_FILES, readPanelTemplate } from "./panelHtml";
import type { StaticAnalysisResult } from "./staticAnalyzer";
import { McpTrafficEntry, ServerStats } from "./trafficLog";

/** Everything a freshly loaded inspector needs to show the current state. */
export interface PanelSnapshot {
  /** Logged calls, oldest first. */
  readonly entries: readonly McpTrafficEntry[];
  readonly stats: readonly ServerStats[];
  readonly monitoring: boolean;
  /** Names of the stdio servers routed through the proxy. */
  readonly servers: readonly string[];
  readonly staticAnalysis: readonly StaticAnalysisResult[];
}

/** VS Code sidebar webview provider displaying live MCP traffic and static analysis. */
export class AuditorPanel implements vscode.WebviewViewProvider {
  public static readonly viewType = "sovereign-mcp-auditor.panel";

  private _view?: vscode.WebviewView;
  private _paused = false;

  /**
   * @param _extensionUri root of the installed extension
   * @param _snapshot current state, sent whenever an inspector page finishes loading
   */
  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly _snapshot: () => PanelSnapshot
  ) {}

  /**
   * Bring a newly loaded inspector page up to date. Pages post `ready` when
   * their script has run, so nothing sent here can arrive before the page
   * can handle it.
   */
  public sendSnapshot(webview: vscode.Webview): void {
    const snapshot = this._snapshot();
    for (const entry of snapshot.entries) void webview.postMessage({ type: "update-traffic", entry });
    void webview.postMessage({ type: "update-stats", stats: snapshot.stats });
    void webview.postMessage({ type: "monitoring-state", enabled: snapshot.monitoring, servers: snapshot.servers });
    for (const result of snapshot.staticAnalysis) {
      void webview.postMessage({ type: "static-analysis", serverName: result.serverName, result });
    }
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    webviewView.webview.html = this._getHtml(webviewView.webview);

    // Handle messages from webview
    webviewView.webview.onDidReceiveMessage((message) => {
      switch (message.command) {
        case "ready":
          this.sendSnapshot(webviewView.webview);
          break;
        case "clear":
          vscode.commands.executeCommand("sovereign-mcp-auditor.clearTraffic");
          break;
        case "pause":
          this._paused = message.paused;
          break;
        case "enable-monitoring":
          vscode.commands.executeCommand("sovereign-mcp-auditor.enableMonitoring");
          break;
        case "disable-monitoring":
          vscode.commands.executeCommand("sovereign-mcp-auditor.disableMonitoring");
          break;
      }
    });
  }

  /** Push a new traffic entry to the webview. */
  update(entry: McpTrafficEntry): void {
    if (!this._view || this._paused) return;
    this._view.webview.postMessage({ type: "update-traffic", entry });
  }

  /** Push updated server stats to the webview. */
  updateStats(stats: ServerStats[]): void {
    if (!this._view) return;
    this._view.webview.postMessage({ type: "update-stats", stats });
  }

  /** Clear the traffic display. */
  clear(): void {
    if (!this._view) return;
    this._view.webview.postMessage({ type: "clear" });
  }

  /** Notify webview of monitoring state change. */
  setMonitoringState(enabled: boolean, servers: string[]): void {
    if (!this._view) return;
    this._view.webview.postMessage({ type: "monitoring-state", enabled, servers });
  }

  /** Push static analysis results for a server to the webview. */
  updateStaticAnalysis(serverName: string, result: StaticAnalysisResult): void {
    if (!this._view) return;
    this._view.webview.postMessage({ type: "static-analysis", serverName, result });
  }

  /** HTML for an editor-tab inspector (the openPanel command) shown in `webview`. */
  public getHtmlForEditorTab(webview: vscode.Webview): string {
    return this._getHtml(webview);
  }

  private _getHtml(webview: vscode.Webview): string {
    const fileUri = (relative: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, ...relative.split("/"))).toString();
    return fillPanelTemplate(readPanelTemplate(this._extensionUri.fsPath), {
      cspSource: webview.cspSource,
      styleUri: fileUri(PANEL_FILES.style),
      scriptUri: fileUri(PANEL_FILES.script),
      slowCallThresholdMs: vscode.workspace.getConfiguration("sovereign-mcp-auditor").get<number>("slowCallThresholdMs"),
    });
  }
}
