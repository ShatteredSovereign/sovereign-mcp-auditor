/**
 * Built-binary probe: every CLI entry point rejects unknown flags with a
 * stderr message and a non-zero exit, including after --help / --version.
 */
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const cli = path.join(__dirname, "..", "out", "cli.js");

function run(args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const UNKNOWN = [
  ["--bogus"],
  ["-Z"],
  ["--unknown=1"],
  ["--help", "--bogus"],
  ["-h", "-Z"],
  ["--version", "--unknown=1"],
  ["help", "--bogus"],
  ["scan", "--bogus"],
  ["scan", "--help", "--bogus"],
  ["feedback", "--bogus"],
  ["feedback", "--help", "--bogus"],
  ["audit-log", "--bogus"],
  ["audit-log", "--help", "-Z"],
  ["check-update", "--bogus"],
  ["check-update", "--help", "--unknown=1"],
  ["update", "--bogus"],
  ["update", "-h", "--bogus"],
] as const;

describe("compiled CLI unknown flags", () => {
  it("rejects unknown flags on every entry point with stderr and a non-zero exit", () => {
    for (const args of UNKNOWN) {
      const result = run(args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stderr.length, args.join(" ")).toBeGreaterThan(0);
      expect(result.stdout, args.join(" ")).not.toMatch(/^Usage:/);
    }
  }, 30_000);

  it("still accepts the documented help and version forms", () => {
    for (const args of [["--help"], ["-h"], ["help"], ["scan", "--help"], ["--version"], ["-v"], ["feedback", "--help"], ["audit-log", "--help"], ["check-update", "--help"]] as const) {
      expect(run(args).status, args.join(" ")).toBe(0);
    }
  }, 30_000);
});
