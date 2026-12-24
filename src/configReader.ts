/**
 * configReader.ts — Sovereign MCP Auditor
 *
 * The extension's view of configDiscovery.ts: it supplies the open
 * workspace and the running editor's user directory, reads only the files
 * Enable Monitoring may rewrite (other harnesses are covered by the CLI), and
 * remembers the problems of the last read for the warning that names
 * skipped files.
 */

import * as vscode from "vscode";
import { currentHost, discoverMcpConfigs } from "./configDiscovery";
import type { ConfigProblem, McpConfig } from "./configFile";

export type { McpConfigSource, ConfigScope } from "./configSources";
export type { ConfigProblem, McpConfig, McpServerConfig } from "./configFile";

/** Problems found by the most recent {@link readAllMcpConfigs} call. */
let lastProblems: readonly ConfigProblem[] = [];

/** The running editor's `User` directory, set once on activation. */
let editorUserDir: string | undefined;
let editorEnv: Readonly<Record<string, string | undefined>> = {};

/**
 * Tell the reader where this editor keeps its user settings. VS Code, VS Code
 * Insiders, Cursor and portable installs each have their own; the extension
 * derives it from its global storage folder (`<User>/globalStorage/<id>`).
 */
export function setEditorUserDir(dir: string | undefined, env: Readonly<Record<string, string | undefined>> = {}): void {
  editorUserDir = dir;
  editorEnv = env;
}

/** Config files the last {@link readAllMcpConfigs} call had to skip, and why. */
export function lastConfigProblems(): readonly ConfigProblem[] {
  return lastProblems;
}

/** First workspace folder, if one is open. */
export function workspaceRoot(): string | undefined {
  const folders = vscode.workspace.workspaceFolders;
  return folders?.[0]?.uri.fsPath;
}

/**
 * Read every MCP config that exists and lists at least one server, workspace
 * files first. Files that exist but cannot be read are recorded in
 * {@link lastConfigProblems}.
 */
export function readAllMcpConfigs(): McpConfig[] {
  const root = workspaceRoot();
  const host = currentHost(editorEnv);
  const discovery = discoverMcpConfigs({ ...(root !== undefined ? { workspaceRoot: root } : {}), ...(editorUserDir !== undefined ? { userDir: editorUserDir } : {}), rewritableOnly: true }, host);
  lastProblems = discovery.problems;
  return [...discovery.configs];
}
