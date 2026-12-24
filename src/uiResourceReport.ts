/**
 * @file uiResourceReport.ts
 * @description Shows MCP App findings: a notification for new warnings, and a
 * read-only plain-text report on demand. Analysis lives in uiResources.ts.
 *
 * Each warning is announced at most once per window. The report never
 * renders a bundle: it shows facts about it (size, hash, origins, declared
 * policy) as plain text, so opening it cannot run or fetch anything.
 */

import * as vscode from "vscode";
import { reveal } from "./hiddenText";
import type { ReadOnlyDocs } from "./readOnlyDocs";
import type { ToolListing } from "./toolCatalog";
import type { AppBundle, AppReport, UiResources } from "./uiResources";

const DEFAULT_SHORT_MAX = 60;

/** Displays and notifies on MCP App UI resource findings inside VS Code. */
export class UiResourceReport {
  private readonly announced = new Set<string>();

  constructor(
    private readonly resources: UiResources,
    private readonly listings: () => readonly ToolListing[],
    private readonly docs: ReadOnlyDocs
  ) {}

  /** Re-check after something new was seen; notify about warnings not announced before. */
  async refresh(): Promise<void> {
    const fresh = this.collectFreshWarnings();
    if (fresh.length === 0) return;
    const apps = [...new Set(fresh.map(({ app }) => `"${short(app.uri)}" from "${short(app.server)}"`))];
    const choice = await vscode.window.showWarningMessage(
      `MCP Auditor: ${fresh.length} warning(s) about MCP App UI ${apps.join(", ")}. First: ${short(fresh[0]?.message ?? "", 200)}`,
      "Show Report",
    );
    if (choice === "Show Report") await this.show();
  }

  private collectFreshWarnings(): Array<{ app: AppReport; message: string }> {
    const fresh: Array<{ app: AppReport; message: string }> = [];
    for (const app of this.resources.apps(this.listings())) {
      for (const f of app.bundle?.findings ?? []) {
        const key = [app.server, app.uri, f.rule, f.message].join("\u0000");
        if (f.severity !== "warning" || this.announced.has(key)) continue;
        this.announced.add(key);
        fresh.push({ app, message: f.message });
      }
    }
    return fresh;
  }

  async show(): Promise<void> {
    await this.docs.show("MCP App UI resources", renderAppReport(this.resources.apps(this.listings())), "plaintext");
  }
}

/** Plain-text report of every known app. */
export function renderAppReport(apps: readonly AppReport[]): string {
  const lines = [
    "# MCP App UI resources",
    "",
    "A static reading of each ui:// bundle the host loaded, compared with the policy its server declared in _meta.ui.",
    "The bundles are never rendered or run here. Findings describe what the code could do, not what it did:",
    "the proxy cannot see messages between a running UI and the host.",
    "",
  ];
  if (apps.length === 0) lines.push("No MCP Apps seen yet. They appear when a server lists a tool with _meta.ui or the host reads a ui:// resource.");
  for (const app of apps) lines.push(...renderSingleApp(app));
  return lines.join("\n") + "\n";
}

function visibilityText(visibility: readonly string[]): string {
  if (!visibility.includes("model")) return "app only: hidden from the model, callable by the UI";
  return visibility.includes("app") ? "model and app" : "model only";
}

function bundleLines(b: AppBundle): string[] {
  const lines: string[] = [];
  const s = b.scan;
  if (s) {
    lines.push(
      `- Bundle: ${s.chars.toLocaleString("en-US")} characters, SHA-256 ${s.sha256}${b.mimeType ? `, ${line(b.mimeType)}` : ""}`,
      `- Contains: ${s.counts.scripts} script(s) (${s.counts.inlineScripts} inline), ${s.counts.eventHandlers} inline event handler(s), ${s.counts.iframes} frame(s), ${s.counts.forms} form(s)`
    );
    if (s.metaCsp) lines.push(`- The bundle sets its own CSP: ${line(s.metaCsp)}`);
  }
  for (const h of b.previousHashes) lines.push(`- Earlier SHA-256 this window: ${h}`);
  const csp = b.declared.csp;
  lines.push(csp
    ? `- Declared CSP: connect [${list(csp.connectDomains)}], resource [${list(csp.resourceDomains)}], frame [${list(csp.frameDomains)}], base-uri [${list(csp.baseUriDomains)}]`
    : "- Declared CSP: none (hosts then allow no external origins)");
  if (b.declared.permissions.length > 0) lines.push(`- Declared permissions: ${list(b.declared.permissions)}`);
  if (b.declared.domain) lines.push(`- Declared domain: ${line(b.declared.domain)}`);
  if (s && s.urls.length > 0) lines.push("- External references:", ...s.urls.map((u) => `  - ${line(u.origin)} · ${u.use} · ${line(u.where)}`));
  lines.push("", "Findings:");
  if (b.findings.length === 0) lines.push("- None.");
  for (const f of b.findings) lines.push(`- ${f.severity} · ${f.rule} · ${line(f.message)}`);
  return lines;
}

function list(items: readonly string[]): string {
  return items.map(line).join(", ");
}

/** Server-chosen text on one line, hidden characters shown. */
function line(text: string): string {
  return reveal(text).replace(/\s+/g, " ").slice(0, 300);
}

function short(text: string, max = DEFAULT_SHORT_MAX): string {
  const shown = line(text);
  return shown.length > max ? `${shown.slice(0, max - 1)}…` : shown;
}

function renderSingleApp(app: AppReport): string[] {
  const out = [`## ${line(app.uri)} (server ${line(app.server)})`, ""];
  for (const t of app.tools) {
    const note = t.deprecatedKey ? ' (uses the deprecated _meta["ui/resourceUri"] key)' : "";
    out.push(`- Tool ${line(t.name)}: ${visibilityText(t.visibility)}${note}`);
  }
  if (app.tools.length === 0) out.push("- No listed tool points at this resource.");
  out.push(...(app.bundle ? bundleLines(app.bundle) : ["- Bundle: not read by the host yet."]), "");
  return out;
}
