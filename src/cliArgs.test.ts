import { describe, expect, it } from "vitest";
import { parseCliArgs } from "./cliArgs";

describe("parseCliArgs", () => {
  it("parses scan and its options", () => {
    expect(parseCliArgs(["scan"])).toEqual({ kind: "scan", workspace: undefined, json: false, includeGlobal: true });
    expect(parseCliArgs(["scan", "--workspace", "proj", "--json", "--no-global"])).toEqual({ kind: "scan", workspace: "proj", json: true, includeGlobal: false });
    expect(parseCliArgs(["scan", "--workspace=a b"])).toMatchObject({ workspace: "a b" });
  });

  it("shows help with -h, the version with -v, and calls no command a usage error", () => {
    expect(parseCliArgs([])).toEqual({ kind: "error", message: "no command given" });
    expect(parseCliArgs(["-h"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["scan", "--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["-v"])).toEqual({ kind: "version" });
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
