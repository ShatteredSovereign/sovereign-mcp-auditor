/**
 * @file testSupport.ts
 * @description Helpers shared by the test files: temporary directories and a
 * builder for proxied server entries. Not part of the shipped extension.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** Create an empty temporary directory. The caller removes it with {@link removeDir}. */
export function makeTempDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `mcp-auditor-${label}-`));
}

/** Remove a directory created by {@link makeTempDir}. */
export function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Write `value` as JSON to `dir/name` and return the path. */
export function writeJson(dir: string, name: string, value: unknown): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf-8");
  return file;
}

/** Read `file` back as parsed JSON. */
export function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
}

/** The `command`/`args` pair of an entry the auditor proxy has wrapped. */
export function proxiedEntry(name: string, command: string, args: string[]): { command: string; args: string[] } {
  return {
    command: "node",
    args: [
      "/ext/src/mcpProxy.js",
      "--server", name,
      "--ipc", "/tmp/auditor.sock",
      "--", command, ...args,
    ],
  };
}
