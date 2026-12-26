import { describe, expect, it } from "vitest";
import { parseCliArgs } from "./cliArgs";

const scan = { kind: "scan", workspace: undefined, format: "text", failOn: "high", sarifRoot: undefined, includeGlobal: true } as const;

describe("parseCliArgs", () => {
  it("parses scan and its options", () => {
    expect(parseCliArgs(["scan"])).toEqual(scan);
    expect(parseCliArgs(["scan", "--workspace", "proj", "--json", "--no-global"])).toEqual({ ...scan, workspace: "proj", format: "json", includeGlobal: false });
    expect(parseCliArgs(["scan", "--workspace=a b"])).toMatchObject({ workspace: "a b" });
  });

  it("takes the output format from --format, with --json as a synonym for json", () => {
    expect(parseCliArgs(["scan", "--format", "sarif"])).toMatchObject({ format: "sarif" });
    expect(parseCliArgs(["scan", "--format=json"])).toMatchObject({ format: "json" });
    expect(parseCliArgs(["scan", "--format", "text"])).toMatchObject({ format: "text" });
    expect(parseCliArgs(["scan", "--json", "--format", "json"])).toMatchObject({ format: "json" });
  });

  it("rejects an unknown format and two formats that disagree", () => {
    expect(parseCliArgs(["scan", "--format", "xml"])).toMatchObject({ kind: "error", message: "--format must be one of text, json, sarif, not 'xml'" });
    expect(parseCliArgs(["scan", "--format"])).toMatchObject({ kind: "error", message: "--format needs one of text, json, sarif" });
    expect(parseCliArgs(["scan", "--json", "--format", "sarif"])).toMatchObject({ kind: "error", message: "conflicting output formats 'json' and 'sarif'" });
    expect(parseCliArgs(["scan", "--format", "sarif", "--json"])).toMatchObject({ kind: "error" });
  });

  it("takes --fail-on critical, high, medium or none, and defaults to high", () => {
    for (const level of ["critical", "high", "medium", "none"]) expect(parseCliArgs(["scan", "--fail-on", level])).toMatchObject({ failOn: level });
    expect(parseCliArgs(["scan", "--fail-on=medium"])).toMatchObject({ failOn: "medium" });
    expect(parseCliArgs(["scan", "--fail-on", "low"])).toMatchObject({ kind: "error", message: "--fail-on must be one of critical, high, medium, none, not 'low'" });
    expect(parseCliArgs(["scan", "--fail-on"])).toMatchObject({ kind: "error" });
    expect(parseCliArgs(["scan", "--fail-on", "high", "--fail-on", "none"])).toMatchObject({ kind: "error", message: "--fail-on given twice" });
  });

  it("takes --sarif-root only together with --format sarif", () => {
    expect(parseCliArgs(["scan", "--format", "sarif", "--sarif-root", "/repo"])).toMatchObject({ format: "sarif", sarifRoot: "/repo" });
    expect(parseCliArgs(["scan", "--sarif-root", "/repo"])).toMatchObject({ kind: "error", message: "--sarif-root only applies to --format sarif" });
    expect(parseCliArgs(["scan", "--format", "sarif", "--sarif-root"])).toMatchObject({ kind: "error", message: "--sarif-root needs a folder" });
  });

  it("does not mistake an inherited property name for an option", () => {
    for (const name of ["--constructor", "--toString", "--__proto__"]) expect(parseCliArgs(["scan", name, "x"])).toMatchObject({ kind: "error", message: `unknown option '${name}'` });
  });

  it("shows help with -h, help, the version with -v, and calls no command a usage error", () => {
    expect(parseCliArgs([])).toEqual({ kind: "error", message: "no command given" });
    expect(parseCliArgs(["-h"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["scan", "--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["scan", "-h"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["-v"])).toEqual({ kind: "version" });
    expect(parseCliArgs(["--version"])).toEqual({ kind: "version" });
  });

  it("rejects unknown or extra flags after help and version", () => {
    for (const argv of [
      ["--help", "--bogus"],
      ["--help", "-Z"],
      ["--help", "--unknown=1"],
      ["-h", "--bogus"],
      ["help", "--bogus"],
      ["scan", "--help", "--bogus"],
      ["--version", "--bogus"],
      ["--version", "-Z"],
      ["-v", "--unknown=1"],
      ["--help", "--json"],
    ]) {
      expect(parseCliArgs(argv), argv.join(" ")).toMatchObject({ kind: "error" });
    }
    expect(parseCliArgs(["--help", "--version"])).toEqual({ kind: "error", message: "cannot combine --help and --version" });
  });

  it("rejects unknown commands and options, a missing folder and a repeated --workspace", () => {
    expect(parseCliArgs(["fix"])).toMatchObject({ kind: "error", message: "unknown command 'fix'" });
    expect(parseCliArgs(["scan", "--write"])).toMatchObject({ kind: "error" });
    expect(parseCliArgs(["scan", "--workspace"])).toMatchObject({ kind: "error", message: "--workspace needs a folder" });
    expect(parseCliArgs(["scan", "--workspace", "--json"])).toMatchObject({ kind: "error" });
    expect(parseCliArgs(["scan", "--workspace="])).toMatchObject({ kind: "error" });
    expect(parseCliArgs(["scan", "--workspace", "a", "--workspace", "b"])).toMatchObject({ kind: "error", message: "--workspace given twice" });
  });
});
