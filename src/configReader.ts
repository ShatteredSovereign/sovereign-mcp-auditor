/**
 * configReader.ts — Sovereign MCP Auditor
 *
 * Finds and parses the MCP server configs listed in configSources.ts: the
 * workspace's Cursor and VS Code files, and the user-level files of the
 * editor, Cursor and Claude Desktop. Files are read as JSONC.
 */

import * as os from "os";
import * as vscode from "vscode";
import { configLocations, type ConfigLocation } from "./configSources";
import { readConfigAt, type ConfigProblem, type McpConfig } from "./configFile";

export type { McpConfigSource, ConfigScope } from "./configSources";
export type { ConfigProblem, McpConfig, McpServerConfig } from "./configFile";

/** Problems found by the most recent {@link readAllMcpConfigs} call. */
let lastProblems: ConfigProblem[] = [];

/** The running editor's `User` directory, set once on activation. */
let editorUserDir: string | undefined;

/**
 * Tell the reader where this editor keeps its user settings. VS Code, VS Code
 * Insiders, Cursor and portable installs each have their own; the extension
 * derives it from its global storage folder (`<User>/globalStorage/<id>`).
 */
export function setEditorUserDir(dir: string | undefined): void {
  editorUserDir = dir;
}

/** Config files the last {@link readAllMcpConfigs} call had to skip, and why. */
export function lastConfigProblems(): readonly ConfigProblem[] {
  return lastProblems;
}

/** Where to look on this machine, for the open workspace. */
export function currentConfigLocations(): ConfigLocation[] {
  const folders = vscode.workspace.workspaceFolders;
  return configLocations({
    platform: process.platform,
    home: os.homedir(),
    appData: process.env["APPDATA"],
    workspaceRoot: folders && folders.length > 0 ? folders[0].uri.fsPath : undefined,
    userDir: editorUserDir,
  });
}

/**
 * Read every MCP config that exists and lists at least one server, workspace
 * files first. Files that exist but cannot be read are recorded in
 * {@link lastConfigProblems}.
 */
export function readAllMcpConfigs(): McpConfig[] {
  lastProblems = [];
  const configs: McpConfig[] = [];
  for (const location of currentConfigLocations()) {
    const config = readConfigAt(location, lastProblems);
    if (config) configs.push(config);
  }
  return configs;
}

