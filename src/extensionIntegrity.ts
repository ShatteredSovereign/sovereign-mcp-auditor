/**
 * extensionIntegrity.ts — Sovereign MCP Auditor
 *
 * Wires tool-definition pin reviews, lint reports, UI resource checks, and
 * argument warnings into the VS Code extension host.
 */

import * as vscode from "vscode";
import { globalTrafficLog, type McpTrafficEntry } from "./trafficLog";
import { ToolCatalog } from "./toolCatalog";
import { DefinitionPins } from "./definitionPins";
import { PinReview } from "./pinReview";
import { LintReport } from "./lintReport";
import { UiResources } from "./uiResources";
import { UiResourceReport } from "./uiResourceReport";
import { appendPinDriftRecord, registerAuditCommands } from "./extensionAudit";
import { reportFailure } from "./extensionCommands";
import type { MonitorController } from "./monitorController";

interface IntegrityWatchers {
  readonly uiResources: UiResources;
  readonly uiReport: UiResourceReport;
  readonly catalog: ToolCatalog;
  readonly pinReview: PinReview;
  readonly lintReport: LintReport;
}

function handleCatalogAndUi(entry: McpTrafficEntry, watchers: IntegrityWatchers): void {
  if (watchers.uiResources.observe(entry)) watchers.uiReport.refresh().catch(reportFailure);
  const listing = watchers.catalog.observe(entry);
  if (!listing) return;
  watchers.pinReview.review(listing).catch(reportFailure);
  watchers.lintReport.refresh().catch(reportFailure);
}

/** Register integrity watchers, persistent audit log commands, and Report a Bug / Feature. */
export function registerAuditAndIntegrity(context: vscode.ExtensionContext, controller: MonitorController): void {
  const { auditLog, docs } = registerAuditCommands(context);
  const catalog = new ToolCatalog();
  const pinReview = new PinReview(new DefinitionPins(context.globalState), docs, (s) => controller.endpointOf(s), (server) => {
    appendPinDriftRecord(auditLog, server);
  });
  const lintReport = new LintReport(() => catalog.listings(), docs);
  const uiResources = new UiResources();
  const uiReport = new UiResourceReport(uiResources, () => catalog.listings(), docs);
  const watchers: IntegrityWatchers = { uiResources, uiReport, catalog, pinReview, lintReport };

  context.subscriptions.push(
    vscode.commands.registerCommand("sovereign-mcp-auditor.forgetToolPins", () => pinReview.forgetAll()),
    vscode.commands.registerCommand("sovereign-mcp-auditor.showToolDefinitions", () => lintReport.show()),
    vscode.commands.registerCommand("sovereign-mcp-auditor.showAppResources", () => uiReport.show()),
    globalTrafficLog.onChange((entry) => handleCatalogAndUi(entry, watchers)),
  );
}
