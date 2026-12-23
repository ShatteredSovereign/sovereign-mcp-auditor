/**
 * The CLI must run under plain Node, so nothing it imports, directly or
 * through other modules, may import `vscode`. Walks the relative-import graph
 * of the source from cli.ts.
 */
import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";

const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;

function importsOf(file: string): string[] {
  const text = fs.readFileSync(file, "utf-8");
  return [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? "");
}

function moduleGraph(entry: string): { files: Set<string>; external: Set<string> } {
  const files = new Set<string>();
  const external = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of importsOf(file)) {
      if (!spec.startsWith(".")) {
        external.add(spec.replace(/^node:/, ""));
        continue;
      }
      const base = path.resolve(path.dirname(file), spec);
      const resolved = [".ts", ".js"].map((ext) => base + ext).find((f) => fs.existsSync(f));
      if (resolved) queue.push(resolved);
    }
  }
  return { files, external };
}

describe("CLI isolation", () => {
  const builtins = new Set(["fs", "path", "os", "crypto", "worker_threads", "child_process", "readline", "stream", "util"]);

  it("imports no vscode API and only Node built-ins", () => {
    const { files, external } = moduleGraph(path.join(__dirname, "cli.ts"));
    expect(files.size).toBeGreaterThan(5);
    expect([...external]).not.toContain("vscode");
    expect([...external].filter((m) => !builtins.has(m))).toEqual([]);
  });

  // The scan worker is loaded by file name, not imported, so the graph above does not reach it.
  it("keeps the scan worker free of the vscode API too", () => {
    const { external } = moduleGraph(path.join(__dirname, "scanWorker.ts"));
    expect([...external].filter((m) => !builtins.has(m))).toEqual([]);
  });
});
