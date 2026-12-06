/**
 * @file proxyLocator.ts
 * @description Finds the bundled stdio proxy script, so the extension never
 * rewrites a user's MCP config to launch a file that is not there.
 */

import * as fs from "fs";
import * as path from "path";

/** Location of the proxy script, relative to the extension root. */
export const PROXY_RELATIVE_PATH: readonly string[] = ["src", "mcpProxy.js"];

/** Outcome of {@link locateProxyScript}. */
export type ProxyLocation =
  | { readonly found: true; readonly path: string }
  | { readonly found: false; readonly expectedPath: string; readonly reason: string };

/**
 * Resolve the proxy script inside an extension install.
 *
 * @param extensionPath absolute path of the installed extension
 * @param exists file check, injectable for tests
 */
export function locateProxyScript(
  extensionPath: string,
  exists: (candidate: string) => boolean = fs.existsSync
): ProxyLocation {
  const expectedPath = path.join(extensionPath, ...PROXY_RELATIVE_PATH);
  if (exists(expectedPath)) return { found: true, path: expectedPath };
  return {
    found: false,
    expectedPath,
    reason: `The proxy script is missing from this install (${expectedPath}). Reinstall the extension; your MCP configuration was not changed.`,
  };
}
