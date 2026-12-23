// @ts-check
/**
 * Traffic Inspector page script. Runs inside the VS Code webview; it talks to
 * the extension only through acquireVsCodeApi().postMessage and the messages
 * the extension posts back (see auditorPanel.ts). Everything that came from
 * MCP traffic is escaped with escHtml/escAttr before it is inserted.
 */
(function () {
"use strict";
  const vscode = acquireVsCodeApi();

  let paused = false;
  let filterServer = 'all';
  let filterType = 'all';
  let entries = [];
  let monitoring = false;
  let monitoredServers = [];
  const staticResults = new Map();
  // Set by the extension from `slowCallThresholdMs` (see panelHtml.ts).
  const SLOW_MS = Number(document.body.dataset.slowCallMs) || 1000;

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

  /** Dot colour, latency text and latency colour for one call. */
  function callStatus(entry) {
    const isSlow = entry.latencyMs !== undefined && entry.latencyMs >= SLOW_MS;
    const dotClass = entry.status === 'success' ? (isSlow ? 'slow' : 'success') : entry.status === 'error' ? 'error' : 'pending';
    if (entry.latencyMs === undefined) return { dotClass, latencyText: 'pending', latencyClass: '' };
    const latencyClass = entry.status === 'error' ? 'error' : isSlow ? 'slow' : '';
    return { dotClass, latencyText: entry.latencyMs + 'ms', latencyClass };
  }

  /** The request and response as display text. */
  function payloadTexts(entry) {
    const reqText = entry.params ? JSON.stringify(entry.params, null, 2) : entry.requestRaw || '(none)';
    const resText = entry.result ? JSON.stringify(entry.result, null, 2)
      : entry.error ? JSON.stringify(entry.error, null, 2)
      : entry.responseRaw || '(pending)';
    return { reqText, resText };
  }

  function buildEntryHtml(entry) {
    const time = new Date(entry.timestamp).toLocaleTimeString('en-US', { hour12: false });
    const { dotClass, latencyText, latencyClass } = callStatus(entry);
    const { reqText, resText } = payloadTexts(entry);
    const isError = !!entry.error;
    // Requests and notifications the server sent to the client (sampling, roots, list_changed).
    const fromServer = entry.initiator === 'server';
    // MCP Apps: the host loading a ui:// bundle.
    const appUi = !!entry.params && typeof entry.params.uri === 'string' && entry.params.uri.startsWith('ui://');

    const escapedReq = escHtml(reqText.slice(0, 2000));
    const escapedRes = escHtml(resText.slice(0, 2000));
    const reqForCopy = escAttr(reqText);
    const resForCopy = escAttr(resText);

    return `
      <div class="traffic-entry" data-id="${escAttr(entry.id)}">
        <div class="call-dot ${dotClass}"></div>
        <div class="call-time">${escHtml(time)}</div>
        <div class="call-server" title="${escAttr(entry.server)}">${escHtml(entry.server)}</div>
        <div class="call-method" title="${escAttr((fromServer ? 'Sent by the server: ' : '') + (appUi ? 'MCP App UI resource: ' : '') + entry.method)}">${fromServer ? '↩ ' : ''}${appUi ? '▣ ' : ''}${escHtml(entry.method)}</div>
        <div class="call-latency ${latencyClass}">${escHtml(latencyText)}</div>
      </div>
      <div class="call-detail" id="detail-${escAttr(entry.id)}">
        <div class="detail-section">
          <div class="detail-label">Request Params</div>
          <pre class="detail-json">${escapedReq}</pre>
        </div>
        <div class="detail-section">
          <div class="detail-label">Response${isError ? ' (Error)' : ''}</div>
          <pre class="detail-json${isError ? ' detail-error' : ''}">${escapedRes}</pre>
        </div>
        <div class="detail-actions">
          <button class="btn-copy-req" data-text="${reqForCopy}">Copy Request</button>
          <button class="btn-copy-res" data-text="${resForCopy}">Copy Response</button>
        </div>
      </div>
    `;
  }

  /** One element with a class and, optionally, text. */
  function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** One row of the Server Health list, as DOM nodes. */
  function serverHealthRow(s) {
    const dotClass = s.successRate === 0 && s.totalCalls > 0 ? 'down' :
                     s.consecutiveErrors >= 2 ? 'degraded' : 'healthy';
    const pct = Math.round(s.successRate * 100);
    const avg = Math.round(s.avgLatencyMs);
    const row = element('div', 'server-row');
    row.append(
      element('div', 'status-dot ' + dotClass),
      element('div', 'server-name', String(s.name)),
      element('div', 'server-stats', `${pct}% · avg ${avg}ms · ${s.totalCalls} calls`),
    );
    return row;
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

    // Built with DOM nodes and textContent, never markup strings, so no value from a
    // server name or its statistics can ever be parsed as HTML.
    rows.replaceChildren(...stats.map(serverHealthRow));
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
      return `<div class="server-row" title="${escAttr(r.sourcePath)}">
        <div class="status-dot ${dotClass}"></div>
        <div class="server-name">${escHtml(r.serverName)}</div>
        <div class="server-stats">${escHtml(label)} · ${escHtml(r.summary)}</div>
      </div>`;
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
})();
