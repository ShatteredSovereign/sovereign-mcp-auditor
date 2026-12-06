/**
 * @file auditorPanel.ts
 * @description WebviewViewProvider that renders the MCP traffic inspector:
 * server health, the live traffic log, and per-call request/response detail.
 *
 * The panel HTML, CSS and script are one template string in this file.
 * Everything that reaches the page from MCP traffic (server, method, ids,
 * payloads) is HTML-escaped before it is inserted.
 */

import * as crypto from "crypto";
import * as vscode from "vscode";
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

    webviewView.webview.html = this._getHtml();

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

  /** Expose HTML for use by the standalone editor-tab panel (openPanel command). */
  public getHtmlForEditorTab(): string {
    return this._getHtml();
  }

  private _getHtml(): string {
    const nonce = getNonce();

    const configured = vscode.workspace
      .getConfiguration("sovereign-mcp-auditor")
      .get<number>("slowCallThresholdMs", DEFAULT_SLOW_CALL_MS);
    const slowCallThresholdMs = Number.isFinite(configured) && configured > 0 ? Math.round(configured) : DEFAULT_SLOW_CALL_MS;

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>MCP Auditor</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--vscode-font-family, 'Segoe UI', sans-serif);
      font-size: var(--vscode-font-size, 12px);
      color: var(--vscode-foreground);
      background: var(--vscode-sideBar-background, #1e1e1e);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    /* ── Toolbar ─────────────────────────────────────── */
    .toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      background: var(--vscode-sideBarSectionHeader-background, #252526);
      border-bottom: 1px solid var(--vscode-panel-border, #333);
      flex-shrink: 0;
      flex-wrap: wrap;
    }

    .toolbar select, .toolbar button {
      background: var(--vscode-dropdown-background, #3c3c3c);
      color: var(--vscode-dropdown-foreground, #cccccc);
      border: 1px solid var(--vscode-dropdown-border, #555);
      border-radius: 3px;
      padding: 2px 6px;
      font-size: 11px;
      cursor: pointer;
    }

    .toolbar button:hover {
      background: var(--vscode-button-hoverBackground, #4a4a4a);
    }

    .toolbar button.active {
      background: var(--vscode-button-background, #0e639c);
      color: var(--vscode-button-foreground, #fff);
      border-color: var(--vscode-button-background, #0e639c);
    }

    .spacer { flex: 1; }

    /* ── Server health ────────────────────────────────── */
    .server-health {
      padding: 6px 8px;
      border-bottom: 1px solid var(--vscode-panel-border, #333);
      flex-shrink: 0;
      max-height: 120px;
      overflow-y: auto;
    }

    .server-health-title {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--vscode-descriptionForeground, #888);
      margin-bottom: 4px;
    }

    .server-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 2px 0;
      font-size: 11px;
    }

    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .status-dot.healthy { background: #4caf50; }
    .status-dot.degraded { background: #ff9800; }
    .status-dot.down { background: #f44336; box-shadow: 0 0 4px #f44336; }
    .status-dot.unknown { background: transparent; border: 1px solid #888; }

    .server-name { font-weight: 600; min-width: 80px; }
    .server-stats { color: var(--vscode-descriptionForeground, #888); font-size: 10px; }

    /* ── Empty / setup state ─────────────────────────── */
    .empty-state {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 20px;
      text-align: center;
      color: var(--vscode-descriptionForeground, #888);
    }

    .empty-state .title {
      font-size: 14px;
      font-weight: 600;
      color: var(--vscode-foreground);
    }

    .setup-btn {
      background: var(--vscode-button-background, #0e639c) !important;
      color: var(--vscode-button-foreground, #fff) !important;
      border: none !important;
      padding: 6px 14px !important;
      border-radius: 3px;
      cursor: pointer;
      font-size: 12px;
    }

    /* ── Traffic list ────────────────────────────────── */
    .traffic-list {
      flex: 1;
      overflow-y: auto;
    }

    .traffic-entry {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      padding: 3px 8px;
      border-bottom: 1px solid var(--vscode-panel-border, #2a2a2a);
      cursor: pointer;
      font-size: 11px;
      transition: background 0.1s;
    }

    .traffic-entry:hover {
      background: var(--vscode-list-hoverBackground, #2a2d2e);
    }

    .traffic-entry.expanded {
      background: var(--vscode-list-activeSelectionBackground, #094771);
    }

    .call-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      margin-top: 4px;
      flex-shrink: 0;
    }
    .call-dot.success { background: #4caf50; }
    .call-dot.error { background: #f44336; }
    .call-dot.slow { background: #ff9800; }
    .call-dot.pending { background: #888; }

    .call-time {
      color: var(--vscode-descriptionForeground, #888);
      min-width: 56px;
      flex-shrink: 0;
    }

    .call-server {
      font-weight: 600;
      min-width: 70px;
      flex-shrink: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .call-method {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--vscode-symbolIcon-methodForeground, #b180d7);
    }

    .call-latency {
      min-width: 50px;
      text-align: right;
      color: var(--vscode-descriptionForeground, #888);
      flex-shrink: 0;
    }
    .call-latency.slow { color: #ff9800; }
    .call-latency.error { color: #f44336; }

    /* ── Expanded detail ────────────────────────────── */
    .call-detail {
      display: none;
      padding: 6px 8px 8px 20px;
      background: var(--vscode-textCodeBlock-background, #1a1a1a);
      border-bottom: 1px solid var(--vscode-panel-border, #333);
    }

    .call-detail.visible { display: block; }

    .detail-section {
      margin-bottom: 6px;
    }

    .detail-label {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--vscode-descriptionForeground, #888);
      margin-bottom: 2px;
    }

    .detail-json {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 10px;
      color: var(--vscode-textPreformat-foreground, #d7ba7d);
      white-space: pre-wrap;
      word-break: break-all;
      max-height: 150px;
      overflow-y: auto;
      background: var(--vscode-editor-background, #1e1e1e);
      padding: 4px 6px;
      border-radius: 2px;
      border: 1px solid var(--vscode-panel-border, #333);
    }

    .detail-error {
      color: #f44336;
    }

    .detail-actions {
      display: flex;
      gap: 6px;
      margin-top: 6px;
    }

    .detail-actions button {
      font-size: 10px;
      padding: 2px 8px;
    }

    /* ── Scrollbar ─────────────────────────────────── */
    ::-webkit-scrollbar { width: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background, #444); border-radius: 3px; }
  </style>
</head>
<body>

<div class="toolbar">
  <select id="filter-server" title="Filter by server">
    <option value="all">All Servers</option>
  </select>
  <select id="filter-type" title="Filter by type">
    <option value="all">All</option>
    <option value="errors">Errors Only</option>
    <option value="slow">Slow Only</option>
  </select>
  <div class="spacer"></div>
  <button id="btn-pause" title="Pause traffic capture">Pause</button>
  <button id="btn-clear" title="Clear traffic log">Clear</button>
</div>

<div class="server-health" id="server-health" style="display:none">
  <div class="server-health-title">Server Health</div>
  <div id="server-rows"></div>
</div>

<div class="empty-state" id="empty-state">
  <div class="title">MCP Traffic Inspector</div>
  <div id="empty-state-msg" style="margin-bottom:10px; line-height:1.5;">
    Ready to monitor MCP traffic.
  </div>
  <button class="setup-btn" id="btn-enable">Enable Monitoring</button>
  <div id="empty-state-sub" style="font-size:10px; color: var(--vscode-descriptionForeground); margin-top:8px; line-height:1.5; text-align:center; max-width:220px;">
    Tracks calls between your AI tool and the MCP servers in your config.
  </div>
</div>

<div class="server-health" id="static-analysis" style="display:none">
  <div class="server-health-title">Static Analysis</div>
  <div id="static-rows"></div>
</div>

<div class="empty-state" id="passive-state" style="display:none;">
  <div class="title" style="color: #4ec9b0;">● Monitoring Active</div>
  <div id="passive-detail" style="margin-bottom:8px; line-height:1.5; text-align:center; max-width:240px;">
    Watching for MCP traffic.<br>No calls recorded yet.
  </div>
  <div style="font-size:10px; color: var(--vscode-descriptionForeground); line-height:1.5; text-align:center; max-width:240px;">
    Traffic appears here when your AI tool calls an MCP server.
    If the tool was already running, restart it so its servers relaunch through the auditor.
  </div>
</div>

<div class="traffic-list" id="traffic-list" style="display:none"></div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  
  let paused = false;
  let filterServer = 'all';
  let filterType = 'all';
  let entries = [];
  let monitoring = false;
  let monitoredServers = [];
  const staticResults = new Map();
  const SLOW_MS = ${slowCallThresholdMs};

  // ── Toolbar ───────────────────────────────────────────────────────────────

  document.getElementById('btn-pause').addEventListener('click', function() {
    paused = !paused;
    this.textContent = paused ? 'Resume' : 'Pause';
    this.classList.toggle('active', paused);
    vscode.postMessage({ command: 'pause', paused });
  });

  document.getElementById('btn-clear').addEventListener('click', function() {
    entries = [];
    renderTraffic();
    vscode.postMessage({ command: 'clear' });
  });

  document.getElementById('filter-server').addEventListener('change', function() {
    filterServer = this.value;
    renderTraffic();
  });

  document.getElementById('filter-type').addEventListener('change', function() {
    filterType = this.value;
    renderTraffic();
  });

  document.getElementById('btn-enable').addEventListener('click', function() {
    vscode.postMessage({ command: 'enable-monitoring' });
  });

  // ── Message handler ──────────────────────────────────────────────────────

  window.addEventListener('message', event => {
    const msg = event.data;
    switch (msg.type) {
      case 'update-traffic':
        handleTrafficEntry(msg.entry);
        break;
      case 'update-stats':
        renderServerHealth(msg.stats);
        break;
      case 'clear':
        entries = [];
        renderTraffic();
        break;
      case 'monitoring-state':
        updateMonitoringState(msg.enabled, msg.servers);
        break;
      case 'static-analysis':
        staticResults.set(msg.serverName, msg.result);
        renderStaticAnalysis();
        break;
    }
  });

  // ── Traffic entries ──────────────────────────────────────────────────────

  function handleTrafficEntry(entry) {
    // Check for existing entry (update) vs new
    const idx = entries.findIndex(e => e.id === entry.id);
    if (idx >= 0) {
      entries[idx] = { ...entries[idx], ...entry };
    } else {
      entries.unshift(entry); // newest first
      if (entries.length > 500) entries.pop();

      // Update server filter dropdown
      updateServerFilter(entry.server);
    }

    if (!paused) renderTraffic();
  }

  function updateServerFilter(serverName) {
    const sel = document.getElementById('filter-server');
    const exists = Array.from(sel.options).some(o => o.value === serverName);
    if (!exists) {
      const opt = document.createElement('option');
      opt.value = serverName;
      opt.textContent = serverName;
      sel.appendChild(opt);
    }
  }

  function renderTraffic() {
    const list = document.getElementById('traffic-list');
    const empty = document.getElementById('empty-state');

    const filtered = entries.filter(e => {
      if (filterServer !== 'all' && e.server !== filterServer) return false;
      if (filterType === 'errors' && e.status !== 'error') return false;
      if (filterType === 'slow' && (e.latencyMs === undefined || e.latencyMs < SLOW_MS)) return false;
      return true;
    });

    if (entries.length === 0) {
      showIdleState();
      return;
    }

    // If there are entries, always hide passive-state and empty-state regardless of monitoring messages
    const passiveEl = document.getElementById('passive-state');
    if (passiveEl) passiveEl.style.display = 'none';
    empty.style.display = 'none';
    list.style.display = 'block';

    list.innerHTML = filtered.map(entry => buildEntryHtml(entry)).join('');

    // Re-attach click handlers
    list.querySelectorAll('.traffic-entry').forEach(el => {
      el.addEventListener('click', function() {
        const id = this.dataset.id;
        const detail = document.getElementById('detail-' + id);
        if (detail) {
          const visible = detail.classList.contains('visible');
          detail.classList.toggle('visible', !visible);
          this.classList.toggle('expanded', !visible);
        }
      });
    });

    // Copy buttons
    list.querySelectorAll('.btn-copy-req').forEach(el => {
      el.addEventListener('click', function(e) {
        e.stopPropagation();
        navigator.clipboard.writeText(this.dataset.text || '');
      });
    });
    list.querySelectorAll('.btn-copy-res').forEach(el => {
      el.addEventListener('click', function(e) {
        e.stopPropagation();
        navigator.clipboard.writeText(this.dataset.text || '');
      });
    });
  }

  function buildEntryHtml(entry) {
    const time = new Date(entry.timestamp).toLocaleTimeString('en-US', { hour12: false });
    const isSlow = entry.latencyMs !== undefined && entry.latencyMs >= SLOW_MS;
    
    let dotClass = entry.status === 'success' ? (isSlow ? 'slow' : 'success') : 
                   entry.status === 'error' ? 'error' : 
                   entry.status === 'pending' ? 'pending' : 'pending';

    let latencyText = 'pending';
    let latencyClass = '';
    if (entry.latencyMs !== undefined) {
      latencyText = entry.latencyMs + 'ms';
      if (entry.status === 'error') latencyClass = 'error';
      else if (isSlow) latencyClass = 'slow';
    }

    const reqText = entry.params ? JSON.stringify(entry.params, null, 2) : 
                    entry.requestRaw || '(none)';
    const resText = entry.result ? JSON.stringify(entry.result, null, 2) :
                    entry.error ? JSON.stringify(entry.error, null, 2) :
                    entry.responseRaw || '(pending)';
    const isError = !!entry.error;
    // Requests and notifications the server sent to the client (sampling, roots, list_changed).
    const fromServer = entry.initiator === 'server';
    // MCP Apps: the host loading a ui:// bundle.
    const appUi = !!entry.params && typeof entry.params.uri === 'string' && entry.params.uri.startsWith('ui://');

    const escapedReq = escHtml(reqText.slice(0, 2000));
    const escapedRes = escHtml(resText.slice(0, 2000));
    const reqForCopy = escAttr(reqText);
    const resForCopy = escAttr(resText);

    return \`
      <div class="traffic-entry" data-id="\${escAttr(entry.id)}">
        <div class="call-dot \${dotClass}"></div>
        <div class="call-time">\${time}</div>
        <div class="call-server" title="\${escAttr(entry.server)}">\${escHtml(entry.server)}</div>
        <div class="call-method" title="\${escAttr((fromServer ? 'Sent by the server: ' : '') + (appUi ? 'MCP App UI resource: ' : '') + entry.method)}">\${fromServer ? '↩ ' : ''}\${appUi ? '▣ ' : ''}\${escHtml(entry.method)}</div>
        <div class="call-latency \${latencyClass}">\${latencyText}</div>
      </div>
      <div class="call-detail" id="detail-\${escAttr(entry.id)}">
        <div class="detail-section">
          <div class="detail-label">Request Params</div>
          <pre class="detail-json">\${escapedReq}</pre>
        </div>
        <div class="detail-section">
          <div class="detail-label">Response\${isError ? ' (Error)' : ''}</div>
          <pre class="detail-json\${isError ? ' detail-error' : ''}">\${escapedRes}</pre>
        </div>
        <div class="detail-actions">
          <button class="btn-copy-req" data-text="\${reqForCopy}">Copy Request</button>
          <button class="btn-copy-res" data-text="\${resForCopy}">Copy Response</button>
        </div>
      </div>
    \`;
  }

  // ── Server health ─────────────────────────────────────────────────────────

  function renderServerHealth(stats) {
    const container = document.getElementById('server-health');
    const rows = document.getElementById('server-rows');

    if (!stats || stats.length === 0) {
      container.style.display = 'none';
      return;
    }

    container.style.display = 'block';

    rows.innerHTML = stats.map(s => {
      const dotClass = s.successRate === 0 && s.totalCalls > 0 ? 'down' :
                       s.consecutiveErrors >= 2 ? 'degraded' : 'healthy';
      const pct = Math.round(s.successRate * 100);
      const avg = Math.round(s.avgLatencyMs);

      return \`<div class="server-row">
        <div class="status-dot \${dotClass}"></div>
        <div class="server-name">\${escHtml(s.name)}</div>
        <div class="server-stats">\${pct}% · avg \${avg}ms · \${s.totalCalls} calls</div>
      </div>\`;
    }).join('');
  }

  // ── Monitoring state ──────────────────────────────────────────────────────

  function updateMonitoringState(enabled, servers) {
    monitoring = enabled;
    monitoredServers = servers || [];
    if (entries.length === 0) showIdleState();
  }

  /** With no calls logged: offer to enable monitoring, or say what to do next. */
  function showIdleState() {
    const emptyState = document.getElementById('empty-state');
    const passiveState = document.getElementById('passive-state');
    document.getElementById('traffic-list').style.display = 'none';
    emptyState.style.display = monitoring ? 'none' : 'flex';
    passiveState.style.display = monitoring ? 'flex' : 'none';
    if (!monitoring) return;
    const detail = document.getElementById('passive-detail');
    detail.textContent = monitoredServers.length === 0
      ? 'Watching for MCP traffic. No servers are configured yet.'
      : 'Monitoring ' + monitoredServers.join(', ') + '. No calls recorded yet.';
  }

  // ── Static analysis ───────────────────────────────────────────────────────

  function renderStaticAnalysis() {
    const container = document.getElementById('static-analysis');
    const results = Array.from(staticResults.values());
    container.style.display = results.length > 0 ? 'block' : 'none';
    document.getElementById('static-rows').innerHTML = results.map(r => {
      const dotClass = r.riskLevel === 'critical' || r.riskLevel === 'high' ? 'down' :
                       r.riskLevel === 'medium' ? 'degraded' :
                       r.riskLevel === 'not-scanned' ? 'unknown' : 'healthy';
      const label = r.riskLevel === 'not-scanned' ? 'not scanned' : r.riskLevel;
      return \`<div class="server-row" title="\${escAttr(r.sourcePath)}">
        <div class="status-dot \${dotClass}"></div>
        <div class="server-name">\${escHtml(r.serverName)}</div>
        <div class="server-stats">\${escHtml(label)} · \${escHtml(r.summary)}</div>
      </div>\`;
    }).join('');
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  function escHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escAttr(value) {
    return escHtml(value)
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Ask the extension for the current state now that the handlers exist.
  vscode.postMessage({ command: 'ready' });
</script>
</body>
</html>`;
  }
}

/** Latency (ms) at which a call is marked slow, unless `slowCallThresholdMs` says otherwise. */
const DEFAULT_SLOW_CALL_MS = 1000;

/** A fresh 128-bit random nonce for the webview's Content-Security-Policy. */
function getNonce(): string {
  return crypto.randomBytes(16).toString("hex");
}
