/**
 * extensionAudit.ts — Sovereign MCP Auditor
 *
 * Persistent audit log commands and issue-reporting UI wiring for VS Code.
 */

import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { globalTrafficLog, TrafficLog } from "./trafficLog";
import { ArgumentWarnings } from "./argumentWarnings";
import { AUDIT_SCHEMA_VERSION, DEFAULT_MAX_FILES, DEFAULT_MAX_FILE_SIZE_BYTES, PersistentAuditLog, resolveAuditLogPath } from "./auditLog";
import { filterAuditRecords, formatAuditTimeline, readAuditLog, type AuditExportFormat } from "./auditLogReader";
import { reportIssue, type ReportIssueUi } from "./reportIssue";
import { reportFailure } from "./extensionCommands";
import { registerReadOnlyDocs, type ReadOnlyDocs } from "./readOnlyDocs";

const BYTES_PER_MEGABYTE = 1024 * 1024;
const DEFAULT_MAX_FILE_SIZE_MB = 10;

/** Create the persistent audit log instance and wire its VS Code commands. */
export function registerAuditCommands(context: vscode.ExtensionContext): { auditLog: PersistentAuditLog; docs: ReadOnlyDocs } {
  const docs = registerReadOnlyDocs(context);
  const auditLogDir = path.join(context.globalStorageUri.fsPath, "audit-logs");
  const auditWarning = (message: string) => { void vscode.window.showWarningMessage(message); };
  const auditLog = new PersistentAuditLog({ ...readAuditLogSettings(auditLogDir, auditWarning), onWarning: auditWarning });

  context.subscriptions.push(
    vscode.commands.registerCommand("sovereign-mcp-auditor.openAuditLog", () => openAuditLogCommand(auditLog).catch(reportFailure)),
    vscode.commands.registerCommand("sovereign-mcp-auditor.exportAuditLog", () => exportAuditLogCommand(auditLog).catch(reportFailure)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("sovereign-mcp-auditor")) {
        auditLog.configure(readAuditLogSettings(auditLogDir, auditWarning));
      }
    }),
    vscode.commands.registerCommand("sovereign-mcp-auditor.reportIssue", () =>
      reportIssue(reportIssueUi(), {
        packageName: "sovereign-mcp-auditor",
        packageVersion: String((context.extension.packageJSON as { version?: unknown }).version),
        nodeVersion: process.version,
        editor: vscode.env.appName + " " + vscode.version,
      }).catch(reportFailure),
    ),
  );
  const argumentWarnings = new ArgumentWarnings((message) => vscode.window.showWarningMessage(message));
  context.subscriptions.push(
    globalTrafficLog.onChange((entry) => argumentWarnings.observe(entry)),
    globalTrafficLog.onChange((entry) => { auditLog.observe(entry); }),
  );
  return { auditLog, docs };
}

/** Record a tool-definition pin drift event in the persistent audit log. */
export function appendPinDriftRecord(auditLog: PersistentAuditLog, server: string): void {
  auditLog.appendRecord({
    schemaVersion: AUDIT_SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    entryId: TrafficLog.generateId(),
    server,
    method: "tools/list",
    tool: null,
    initiator: "server",
    status: "success",
    latencyMs: null,
    argKeys: [],
    warnings: ["tool-definition-changed"],
  });
}

/** Read persistent audit log settings from VS Code configuration. */
function readAuditLogSettings(defaultDir: string, onWarning: (message: string) => void): {
  enabled: boolean;
  filePath: string;
  maxFileSizeBytes: number;
  maxFiles: number;
} {
  const config = vscode.workspace.getConfiguration("sovereign-mcp-auditor");
  const enabled = config.get<boolean>("auditLogEnabled", true);
  const configuredPath = config.get<string>("auditLogPath", "");
  const maxMb = config.get<number>("auditLogMaxFileSizeMb", DEFAULT_MAX_FILE_SIZE_MB);
  const maxFiles = config.get<number>("auditLogMaxFiles", DEFAULT_MAX_FILES);
  const resolved = resolveAuditLogPath(configuredPath, defaultDir);
  let filePath = path.join(defaultDir, "audit.jsonl");
  if (resolved.ok) {
    filePath = resolved.filePath;
  } else if (enabled) {
    onWarning(`Sovereign MCP Auditor: invalid auditLogPath setting (${resolved.reason}); using default location.`);
  }
  const maxFileSizeBytes = Number.isFinite(maxMb) && maxMb >= 1 ? Math.floor(maxMb * BYTES_PER_MEGABYTE) : DEFAULT_MAX_FILE_SIZE_BYTES;
  return { enabled, filePath, maxFileSizeBytes, maxFiles };
}

/** Open the active JSONL audit log file in the editor. */
async function openAuditLogCommand(auditLog: PersistentAuditLog): Promise<void> {
  const target = auditLog.activePath;
  if (!fs.existsSync(target)) {
    void vscode.window.showInformationMessage(`Sovereign MCP Auditor: no audit log file exists yet at ${target}. Enable monitoring and run an MCP call to start logging.`);
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false });
}

/** Export the local audit trail (including rotated files) for incident review. */
async function exportAuditLogCommand(auditLog: PersistentAuditLog): Promise<void> {
  const target = auditLog.activePath;
  const dir = path.dirname(target);
  if (!fs.existsSync(target) && !fs.existsSync(dir)) {
    void vscode.window.showInformationMessage("Sovereign MCP Auditor: no audit log entries exist yet to export.");
    return;
  }
  const picked = await vscode.window.showQuickPick(
    [
      { label: "JSONL (.jsonl)", description: "One JSON record per line (machine-readable)", format: "jsonl" as AuditExportFormat, ext: "jsonl" },
      { label: "CSV (.csv)", description: "Spreadsheet-safe table with formula neutralization", format: "csv" as AuditExportFormat, ext: "csv" },
      { label: "Incident Timeline (.txt)", description: "Human-readable chronological table", format: "table" as AuditExportFormat, ext: "txt" },
      { label: "JSON (.json)", description: "Pretty-printed JSON document with metadata", format: "json" as AuditExportFormat, ext: "json" },
    ],
    { title: "Sovereign MCP Auditor: Export Audit Trail format", ignoreFocusOut: true }
  );
  if (!picked) return;
  const readTarget = fs.existsSync(target) ? target : dir;
  const { records, skippedLines } = readAuditLog(readTarget, { includeRotated: true });
  const filtered = filterAuditRecords(records, {});
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const defaultUri = vscode.Uri.file(path.join(os.homedir(), `mcp-audit-trail-${stamp}.${picked.ext}`));
  const saveUri = await vscode.window.showSaveDialog({
    defaultUri,
    saveLabel: "Export Audit Trail",
    filters: { [picked.label]: [picked.ext] },
  });
  if (!saveUri) return;
  const content = formatAuditTimeline(filtered, picked.format, skippedLines);
  fs.writeFileSync(saveUri.fsPath, content + (content.endsWith("\n") ? "" : "\n"), { encoding: "utf8", mode: 0o600 });
  const skippedNote = skippedLines > 0 ? ` (${skippedLines} malformed line(s) skipped)` : "";
  void vscode.window.showInformationMessage(`Sovereign MCP Auditor: exported ${filtered.length} audit record(s) to ${saveUri.fsPath}${skippedNote}.`);
}


function reportIssueUi(): ReportIssueUi {
  return {
    pickKind: async () => {
      const picked = await vscode.window.showQuickPick(
        [
          { label: "Bug report", description: "Something does not work", report: "bug" as const },
          { label: "Feature request", description: "Something you would like it to do", report: "feature" as const },
        ],
        { title: "Sovereign MCP Auditor: what would you like to report?", ignoreFocusOut: true }
      );
      return picked?.report;
    },
    ask: (prompt) => Promise.resolve(vscode.window.showInputBox({ prompt, ignoreFocusOut: true })),
    showDraft: async (markdown) => {
      const doc = await vscode.workspace.openTextDocument({ language: "markdown", content: markdown });
      await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false });
    },
    choose: async (message, actions) => vscode.window.showInformationMessage(message, ...actions),
    openExternal: async (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
    copy: async (text) => vscode.env.clipboard.writeText(text),
    notify: (message) => { void vscode.window.showInformationMessage(message); },
  };
}
