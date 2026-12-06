/**
 * @file monitoringScope.ts
 * @description Which config files Enable Monitoring may rewrite, and the text
 * that tells the user exactly which files those are before anything changes.
 *
 * By default only the open workspace's files are rewritten. User-level files
 * (the editor's user `mcp.json` and `settings.json`, `~/.cursor/mcp.json`,
 * Claude Desktop's config) affect every window and other apps, so they are
 * rewritten only when the user opts in with `configScope: "workspaceAndGlobal"`.
 */

import type { McpConfig } from "./configFile";

/** Value of the `sovereign-mcp-auditor.configScope` setting. */
export type ScopeSetting = "workspace" | "workspaceAndGlobal";

/** Read the setting's raw value; anything unexpected means the safe default. */
export function scopeSettingFrom(value: unknown): ScopeSetting {
  return value === "workspaceAndGlobal" ? "workspaceAndGlobal" : "workspace";
}

/** The configs to rewrite, and the global ones left alone because of the scope setting. */
export interface ScopeSelection {
  readonly selected: readonly McpConfig[];
  readonly skippedGlobal: readonly McpConfig[];
}

function hasStdioServer(config: McpConfig): boolean {
  return config.servers.some((s) => s.transport === "stdio" && !!s.command);
}

/**
 * Split `configs` by scope. Files with no stdio server are dropped: there is
 * nothing to rewrite in them. So are read-only files (other harnesses' configs,
 * see configSources.ts): the CLI scans them; Enable Monitoring never rewrites them.
 */
export function selectConfigs(configs: readonly McpConfig[], scope: ScopeSetting): ScopeSelection {
  const withStdio = configs.filter((c) => c.rewritable && hasStdioServer(c));
  if (scope === "workspaceAndGlobal") return { selected: withStdio, skippedGlobal: [] };
  return {
    selected: withStdio.filter((c) => c.scope === "workspace"),
    skippedGlobal: withStdio.filter((c) => c.scope === "global"),
  };
}

function describe(config: McpConfig): string {
  const names = config.servers.filter((s) => s.transport === "stdio" && !!s.command).map((s) => s.name);
  return `• ${config.filePath} (${config.label}: ${names.join(", ")})`;
}

/** Text for the confirmation dialog: every file that will change, and every global file that will not. */
export function describeRewrite(selection: ScopeSelection): string {
  const lines = [
    "These files will be rewritten so their stdio servers run through the auditor's proxy. Each is backed up first and put back when you disable monitoring or close the window:",
    ...selection.selected.map(describe),
  ];
  if (selection.skippedGlobal.length > 0) {
    lines.push(
      "",
      "Not changed (user-level files; set sovereign-mcp-auditor.configScope to \"workspaceAndGlobal\" to include them):",
      ...selection.skippedGlobal.map(describe)
    );
  }
  lines.push("", "Restart your AI tool afterwards so it starts the servers through the proxy.");
  return lines.join("\n");
}

/** True when every selected file was already confirmed in this workspace, so asking again adds nothing. */
export function alreadyConfirmed(selection: ScopeSelection, confirmedPaths: readonly string[]): boolean {
  return selection.selected.length > 0 && selection.selected.every((c) => confirmedPaths.includes(c.filePath));
}
