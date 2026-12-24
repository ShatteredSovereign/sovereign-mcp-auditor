/**
 * extension.ts — Sovereign MCP Auditor
 *
 * VS Code extension entry point. Wires IPC, monitoring, inspector, and commands.
 */

import * as vscode from "vscode";
import * as path from "path";
import { setEditorUserDir } from "./configReader";
import { dispatchProxyMessage, startIpcServer, type IpcServerHandle } from "./ipcServer";
import { MonitorController, STATE_MONITORING } from "./monitorController";
import { InspectorHost, registerCoreCommands, reportFailure } from "./extensionCommands";
import { registerAuditAndIntegrity } from "./extensionIntegrity";

const STATUS_BAR_MESSAGE_MS = 3000;
import { registerStarPrompt } from "./starPromptVscode";

let ipcHandle: IpcServerHandle | null = null;
let monitorController: MonitorController | null = null;

/** Activate the Sovereign MCP Auditor VS Code extension. */
export function activate(context: vscode.ExtensionContext): void {
  // globalStorage is <User>/globalStorage/<extension id>: this editor's own user directory.
  setEditorUserDir(path.dirname(path.dirname(context.globalStorageUri.fsPath)));

  let host: InspectorHost | null = null;
  const onAuditCompleted = registerStarPrompt(context);
  const controller = new MonitorController(context, {
    onAuditCompleted,
    getIpcSocketPath: () => ipcHandle?.socketPath() ?? "",
    onMonitoringStateChanged: () => host?.publishMonitoringState(),
    onStatusBarUpdate: () => host?.updateStatusBar(),
    onStaticAnalysis: (serverName, result) => host?.publishStaticAnalysis(serverName, result),
  });
  monitorController = controller;

  ipcHandle = startIpcServer((message) => {
    dispatchProxyMessage(message, {
      onProxyStarted: (server) => {
        vscode.window.setStatusBarMessage(`MCP Auditor: Proxy active for ${server}`, STATUS_BAR_MESSAGE_MS);
      },
      onServerError: (server, error) => {
        vscode.window.showWarningMessage(`MCP Auditor: ${server} server failed to start — ${error}`);
      },
      onStatsChange: () => host?.publishStats(),
    });
  });
  context.subscriptions.push(ipcHandle);

  host = new InspectorHost(context, controller);
  registerCoreCommands(context, host, controller);
  registerAuditAndIntegrity(context, controller);

  void (async () => {
    await controller.recoverEndedSessions();
    const config = vscode.workspace.getConfiguration("sovereign-mcp-auditor");
    if (config.get<boolean>("enabled", false) || context.workspaceState.get<boolean>(STATE_MONITORING, false)) {
      await controller.enable(context);
    }
  })().catch(reportFailure);
}

/** Dispose IPC handles and restore wrapped configs on extension deactivation. */
export function deactivate(): void {
  ipcHandle?.dispose();
  monitorController?.restoreSync();
}
