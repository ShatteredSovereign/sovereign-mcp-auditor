/**
 * @file starPromptVscode.ts
 * @description Wires the one-time Rate/Star/Feedback prompt (starPrompt.ts) into
 * VS Code: counts completed audits reported by the monitor, and registers
 * "Sovereign MCP Auditor: Star on GitHub" and
 * "Sovereign MCP Auditor: Rate on Marketplace".
 */

import * as vscode from "vscode";
import { reviewUrlFor } from "./marketplaceReview";
import { StarPrompt, type StarPromptUi } from "./starPrompt";

export const STAR_COMMAND = "sovereign-mcp-auditor.starOnGitHub";
export const RATE_COMMAND = "sovereign-mcp-auditor.rateOnMarketplace";
const REPORT_ISSUE_COMMAND = "sovereign-mcp-auditor.reportIssue";

function vscodeUi(): StarPromptUi {
  return {
    showInformationMessage: (message, ...actions) => vscode.window.showInformationMessage(message, ...actions),
    openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
    reviewUrl: () => reviewUrlFor({ uriScheme: vscode.env.uriScheme, appName: vscode.env.appName }),
    sendFeedback: () => vscode.commands.executeCommand(REPORT_ISSUE_COMMAND),
    // A prompt is a courtesy; its failures go to the extension host log, not to the user.
    logFailure: (error) => console.error("Sovereign MCP Auditor star prompt:", error),
  };
}

/**
 * Register the Star on GitHub and Rate on Marketplace commands.
 *
 * @returns Call this once per completed audit (pass it as MonitorController's onAuditCompleted).
 */
export function registerStarPrompt(context: vscode.ExtensionContext): () => void {
  const prompt = new StarPrompt(context.globalState, vscodeUi());
  context.subscriptions.push(
    vscode.commands.registerCommand(STAR_COMMAND, () => prompt.openRepository()),
    vscode.commands.registerCommand(RATE_COMMAND, () => prompt.openReview()),
  );
  return () => {
    void prompt.recordAudit();
  };
}
