/**
 * @file ipcPath.ts
 * @description Where the extension listens for traffic from proxy processes.
 *
 * On Windows this is a named pipe (`\\.\pipe\...`): Node cannot listen on a
 * Unix socket file there. Elsewhere it is a Unix socket in the temporary
 * directory. The name includes the extension host's pid and a random suffix,
 * so two windows, or a restart that reuses a pid, never share one.
 */

import { randomBytes } from "crypto";
import * as path from "path";

/** Inputs for {@link ipcPathFor}; injectable for tests. */
export interface IpcPathOptions {
  readonly platform: NodeJS.Platform;
  readonly pid: number;
  readonly tmpdir: string;
  readonly suffix?: string;
}

/** True when `ipcPath` is a Windows named pipe rather than a file on disk. */
export function isNamedPipe(ipcPath: string): boolean {
  return ipcPath.startsWith("\\\\.\\pipe\\") || ipcPath.startsWith("\\\\?\\pipe\\");
}

/** Build the IPC path for this extension host. */
export function ipcPathFor(options: IpcPathOptions): string {
  const suffix = options.suffix ?? randomBytes(4).toString("hex");
  const name = `sovereign-mcp-auditor-${options.pid}-${suffix}`;
  if (options.platform === "win32") return `\\\\.\\pipe\\${name}`;
  // Unix socket paths are limited to about 104 bytes (macOS) or 108 (Linux).
  return path.join(options.tmpdir, `${name}.sock`);
}
