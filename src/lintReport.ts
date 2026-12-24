/**
 * @file lintReport.ts
 * @description Shows definition-lint findings to the user: a notification for
 * new warnings, and a read-only report on demand.
 *
 * Each finding is announced at most once per window. `info` findings never
 * notify; they appear in the report, where context makes them useful rather
 * than noisy. The report shows definitions with hidden characters revealed,
 * so a person sees the same text the model reads.
 */

import * as vscode from "vscode";
import { canonicalJson } from "./canonicalJson";
import { lintListings, type LintFinding } from "./definitionLint";
import { reveal } from "./hiddenText";
import type { ReadOnlyDocs } from "./readOnlyDocs";
import type { ToolListing } from "./toolCatalog";

const MAX_LOCATION_LEN = 80;
const DEFAULT_SHORT_MAX = 60;

/** Displays and notifies on MCP tool definition lint findings inside VS Code. */
export class LintReport {
  private readonly announced = new Set<string>();

  /** @param listings every server's current listing (the catalog's view) */
  constructor(
    private readonly listings: () => readonly ToolListing[],
    private readonly docs: ReadOnlyDocs
  ) {}

  /** Re-lint after a listing changed; notify about warnings not announced before. */
  async refresh(): Promise<void> {
    const fresh = lintListings(this.listings()).filter((f) => f.severity === "warning" && !this.announced.has(keyOf(f)));
    if (fresh.length === 0) return;
    for (const f of fresh) this.announced.add(keyOf(f));
    const servers = [...new Set(fresh.map((f) => f.server))];
    const rules = [...new Set(fresh.map((f) => f.rule.replace(/-/g, " ")))];
    const choice = await vscode.window.showWarningMessage(
      `MCP Auditor: ${fresh.length} lint warning(s) in tool definitions from ${servers.map((s) => `"${forDisplay(s)}"`).join(", ")} (${rules.join(", ")}). These are patterns worth a look, not proof of an attack.`,
      "Show Report"
    );
    if (choice === "Show Report") await this.show();
  }

  /** Open the full report: findings first, then every definition with hidden characters revealed. */
  async show(): Promise<void> {
    const listings = this.listings();
    // Plain text on purpose: as Markdown, a preview could render server-chosen
    // links or images (and fetch them).
    await this.docs.show("MCP tool definitions (hidden characters revealed)", renderReport(listings, lintListings(listings)), "plaintext");
  }
}

function keyOf(f: LintFinding): string {
  return [f.server, f.tool, f.path, f.rule].join("\u0000");
}

/** Plain text report. Server text is revealed and fenced, never interpreted. */
export function renderReport(listings: readonly ToolListing[], findings: readonly LintFinding[]): string {
  const lines: string[] = [
    "# MCP tool definition lint",
    "",
    "Integrity linting, not an injection detector: these rules match specific, documented tricks, and a clean result means none were seen.",
    "Hidden characters are shown as ⟦markers⟧; Unicode tag characters are decoded.",
    "",
  ];
  if (listings.length === 0) lines.push("No tool listings seen yet. They appear after an AI tool lists a monitored server's tools.", "");
  const order = { warning: 0, info: 1 };
  const sorted = [...findings].sort((a, b) => order[a.severity] - order[b.severity] || a.server.localeCompare(b.server) || a.tool.localeCompare(b.tool));
  lines.push(`## Findings (${findings.length})`, "");
  if (sorted.length === 0) lines.push("None.", "");
  for (const f of sorted) {
    lines.push(`- **${f.severity}** · ${inline(f.server)} / ${inline(f.tool)}${f.path ? ` · \`${reveal(f.path)}\`` : ""} · ${f.rule}`, `  ${f.message}`);
    if (f.excerpt) lines.push("  ```text", ...f.excerpt.replace(/```/g, "ˋˋˋ").split("\n").map((l) => `  ${l}`), "  ```");
  }
  for (const listing of listings) {
    lines.push("", `## ${inline(listing.server)} (${listing.tools.length} tools)`, "", "```json", reveal(canonicalJson(listing.tools, 2)).replace(/```/g, "ˋˋˋ"), "```");
  }
  return lines.join("\n") + "\n";
}

/** Server-chosen text inside a Markdown line: revealed, backticks neutralized, length capped. */
function inline(text: string): string {
  const shown = reveal(text).replace(/`/g, "ˋ").replace(/\n/g, " ");
  return `\`${shown.length > MAX_LOCATION_LEN ? `${shown.slice(0, MAX_LOCATION_LEN - 1)}…` : shown}\``;
}

function forDisplay(name: string): string {
  const shown = reveal(name).replace(/\s+/g, " ");
  return shown.length > DEFAULT_SHORT_MAX ? `${shown.slice(0, DEFAULT_SHORT_MAX - 1)}…` : shown;
}
