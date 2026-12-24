/**
 * @file configDiscovery.ts
 * @description Find and read every MCP config on this machine for a
 * workspace. The one entry point both the extension and the CLI use, so they
 * always agree on which files exist. No VS Code dependency.
 */

import * as os from "os";
import { configLocations, sourceInfo, type ConfigLocation } from "./configSources";
import { readConfigs, type ConfigProblem, type McpConfig } from "./configFile";

/** Options controlling which MCP config scopes and directories are searched. */
export interface DiscoveryOptions {
  /** The workspace folder; without one only user-level files are read. */
  readonly workspaceRoot?: string;
  /** The running editor's `User` directory, when known (see configSources.ts). */
  readonly userDir?: string;
  /** Read user-level files too (default true). The CLI's `--no-global` turns this off. */
  readonly includeGlobal?: boolean;
  /**
   * Read only files Enable Monitoring may rewrite (default false). The
   * extension sets this: it neither rewrites nor scans the other harnesses'
   * files, so reading them would only add warnings about files it does not use.
   */
  readonly rewritableOnly?: boolean;
}

/** What the machine looks like; defaults to this process's. Tests pass their own. */
export interface Host {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Result of discovering MCP client configuration files on the host. */
export interface Discovery {
  /** Every file that was looked for, found or not, in order. */
  readonly searched: readonly ConfigLocation[];
  /** Files that list at least one server, workspace files first. */
  readonly configs: readonly McpConfig[];
  /** Files that exist but could not be read, and why. */
  readonly problems: readonly ConfigProblem[];
}

/** Build a Host descriptor from the current platform/home and an optional environment map. */
export function currentHost(env: Readonly<Record<string, string | undefined>> = {}): Host {
  return { platform: process.platform, home: os.homedir(), env };
}

/** Find and read the MCP configs for `options.workspaceRoot`. Never throws for a bad file; see {@link Discovery.problems}. */
export function discoverMcpConfigs(options: DiscoveryOptions, host: Host = currentHost()): Discovery {
  const appData = host.env["APPDATA"];
  const all = configLocations({
    platform: host.platform,
    home: host.home,
    ...(appData !== undefined ? { appData } : {}),
    env: host.env,
    ...(options.workspaceRoot !== undefined ? { workspaceRoot: options.workspaceRoot } : {}),
    ...(options.userDir !== undefined ? { userDir: options.userDir } : {}),
  });
  const searched = all.filter((l) => (options.includeGlobal !== false || l.scope === "workspace") && (!options.rewritableOnly || sourceInfo(l.source).rewritable));
  return { searched, ...readConfigs(searched) };
}
