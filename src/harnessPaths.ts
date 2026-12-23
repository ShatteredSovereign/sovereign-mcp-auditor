/**
 * @file harnessPaths.ts
 * @description Where each AI tool ("harness") keeps its MCP config on each
 * platform, from that tool's own documentation (links below and in the
 * README). Pure functions of the inputs: no file system or process access, so
 * every path is unit tested for Windows, macOS and Linux on any machine.
 *
 * Sources:
 * - VS Code: https://code.visualstudio.com/docs/copilot/customization/mcp-servers
 * - Claude Desktop: https://modelcontextprotocol.io/quickstart/user
 * - Claude Code: https://code.claude.com/docs/en/mcp (scopes),
 *   https://code.claude.com/docs/en/claude-directory (`CLAUDE_CONFIG_DIR`),
 *   https://code.claude.com/docs/en/managed-mcp and /managed-settings (system directory)
 * - Windsurf: https://docs.windsurf.com/windsurf/cascade/mcp (now redirected; read via the
 *   Wayback Machine, May 2026) and https://docs.devin.ai/cli/reference/configuration/read-config-from (channels)
 * - Devin (Windsurf's successor): https://docs.devin.ai/cli/extensibility/mcp/configuration
 * - OpenClaw: https://docs.openclaw.ai/gateway/configuration and https://docs.openclaw.ai/help/environment
 * - Grok Build: https://docs.grok.com/build/features/mcp-servers and https://x.ai/docs/build/settings
 *   (user config.toml in GROK_HOME, default ~/.grok/config.toml; project .grok/config.toml)
 * - Hermes Agent: https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp and
 *   `get_hermes_home()` in https://github.com/NousResearch/hermes-agent/blob/main/hermes_constants.py
 */

import * as path from "path";

/** What the path functions need to know about the machine. */
export interface MachineInputs {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** `%APPDATA%` on Windows. */
  readonly appData?: string;
  /** Environment variables that move a tool's config (`CLAUDE_CONFIG_DIR`, `HERMES_HOME`, `OPENCLAW_*`, `LOCALAPPDATA`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function pathFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

/** An environment variable's value, or undefined when it is unset or blank. */
function envValue(inputs: MachineInputs, name: string): string | undefined {
  const value = inputs.env?.[name]?.trim();
  return value ? value : undefined;
}

function roamingAppData(inputs: MachineInputs): string {
  return inputs.appData ?? path.win32.join(inputs.home, "AppData", "Roaming");
}

/** Replace a leading `~` with the home folder, as the tools do for their own path variables. */
function expandHome(value: string, inputs: MachineInputs): string {
  return value === "~" || value.startsWith("~/") || value.startsWith("~\\") ? pathFor(inputs.platform).join(inputs.home, value.slice(1)) : value;
}

/** VS Code's default `User` directory on each platform. */
export function defaultVsCodeUserDir(inputs: MachineInputs): string {
  if (inputs.platform === "win32") return path.win32.join(roamingAppData(inputs), "Code", "User");
  if (inputs.platform === "darwin") return path.posix.join(inputs.home, "Library", "Application Support", "Code", "User");
  return path.posix.join(inputs.home, ".config", "Code", "User");
}

/** Claude Desktop's config file on each platform. */
export function claudeDesktopConfigPath(inputs: MachineInputs): string {
  if (inputs.platform === "win32") return path.win32.join(roamingAppData(inputs), "Claude", "claude_desktop_config.json");
  if (inputs.platform === "darwin") return path.posix.join(inputs.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  // Claude Desktop has no official Linux build; this is where earlier versions of the auditor looked.
  return path.posix.join(inputs.home, ".config", "claude", "claude_desktop_config.json");
}

/** Claude Code's `~/.claude.json` (user- and local-scope servers); it moves with `CLAUDE_CONFIG_DIR`. */
export function claudeCodeUserConfigPath(inputs: MachineInputs): string {
  const dir = envValue(inputs, "CLAUDE_CONFIG_DIR");
  return pathFor(inputs.platform).join(dir ? expandHome(dir, inputs) : inputs.home, ".claude.json");
}

/** The system directory that holds Claude Code's `managed-mcp.json` and `managed-settings.json`. */
export function claudeCodeManagedDir(platform: NodeJS.Platform): string {
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
  return "/etc/claude-code";
}

/** Windsurf's `mcp_config.json` for each release channel (stable, Next, Insiders). Same place on every OS. */
export function windsurfConfigPaths(inputs: MachineInputs): { channel: string; filePath: string }[] {
  const p = pathFor(inputs.platform);
  return ["windsurf", "windsurf-next", "windsurf-insiders"].map((channel) => ({ channel, filePath: p.join(inputs.home, ".codeium", channel, "mcp_config.json") }));
}

/** Devin's user-level `mcp_config.json`. */
export function devinUserConfigPath(inputs: MachineInputs): string {
  if (inputs.platform === "win32") return path.win32.join(roamingAppData(inputs), "devin", "mcp_config.json");
  return path.posix.join(inputs.home, ".config", "devin", "mcp_config.json");
}

/** OpenClaw's values for "unset" include the literal strings `undefined` and `null`. */
function openClawEnv(inputs: MachineInputs, name: string): string | undefined {
  const value = envValue(inputs, name);
  return value === undefined || value === "undefined" || value === "null" ? undefined : value;
}

/** OpenClaw's active config file: `OPENCLAW_CONFIG_PATH`, else `<OPENCLAW_STATE_DIR>/openclaw.json`, else `~/.openclaw/openclaw.json`. */
export function openClawConfigPath(inputs: MachineInputs): string {
  const p = pathFor(inputs.platform);
  const explicit = openClawEnv(inputs, "OPENCLAW_CONFIG_PATH");
  if (explicit) return expandHome(explicit, inputs);
  const stateDir = openClawEnv(inputs, "OPENCLAW_STATE_DIR");
  if (stateDir) return p.join(expandHome(stateDir, inputs), "openclaw.json");
  return p.join(openClawEnv(inputs, "OPENCLAW_HOME") ?? inputs.home, ".openclaw", "openclaw.json");
}

/** Hermes Agent's `config.yaml`: `HERMES_HOME`, else `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` elsewhere. */
export function hermesConfigPath(inputs: MachineInputs): string {
  const p = pathFor(inputs.platform);
  const home = envValue(inputs, "HERMES_HOME");
  if (home) return p.join(expandHome(home, inputs), "config.yaml");
  if (inputs.platform === "win32") return p.join(envValue(inputs, "LOCALAPPDATA") ?? p.join(inputs.home, "AppData", "Local"), "hermes", "config.yaml");
  return p.join(inputs.home, ".hermes", "config.yaml");
}

/**
 * Grok Build's user-level config.toml: GROK_HOME/config.toml, else ~/.grok/config.toml
 * (the same path under the user profile on Windows).
 */
export function grokUserConfigPath(inputs: MachineInputs): string {
  const p = pathFor(inputs.platform);
  const home = envValue(inputs, "GROK_HOME");
  return home ? p.join(expandHome(home, inputs), "config.toml") : p.join(inputs.home, ".grok", "config.toml");
}
