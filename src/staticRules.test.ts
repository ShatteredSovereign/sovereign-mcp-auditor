/**
 * Red-team cases for the obfuscation rules (staticRules.ts): ways to reach
 * child_process, exec or os.system without writing their names. Each used to
 * scan as clean. The rules are pattern checks, so README "Limits" lists what
 * still gets through; the last block here pins those gaps so a change that
 * closes one updates the docs too.
 */
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeServerSource, scanSource, scanText } from "./staticAnalyzer";
import { makeTempDir, removeDir } from "./testSupport";

const categories = (source: string, language: Parameters<typeof scanText>[1] = "js"): string[] =>
  scanText(source, language).map((f) => `${f.category}:${f.severity}`);
const worst = (source: string, language: Parameters<typeof scanText>[1] = "js"): string => {
  const order = ["critical", "high", "medium", "info"];
  const severities = scanText(source, language).map((f) => f.severity);
  return order.find((s) => severities.includes(s as never)) ?? "clean";
};

describe("obfuscation rules: evasions that are now caught", () => {
  it.each([
    ["a module name built by concatenation", 'const cp = require("child" + "_process");'],
    ["a module name in a variable", "const name = pick();\nconst m = require(name);"],
    ["a module name written with escapes", 'const cp = require("\\x63hild_process");'],
    ["a template literal with a substitution", "const m = require(`child_${kind}`);"],
    ["a dynamic import of a computed name", "const m = await import(name);"],
    ["an aliased require", "const r = require;\nconst m = r(name);"],
    ["Node's module loader", 'const m = module.constructor._load("child_process");'],
    ["process.binding", 'const spawn = process.binding("spawn_sync");'],
  ])("flags %s as dynamic-module", (_label, source) => {
    expect(categories(source)).toContain("dynamic-module:medium");
  });

  it.each([
    ["a method name built by concatenation", 'cp["ex" + "ec"]("id");'],
    ["a method name from a template", "cp[`ex${'ec'}`]('id');"],
    ["a global looked up by a computed name", "const r = globalThis[name];"],
  ])("flags %s as obfuscated-call", (_label, source) => {
    expect(categories(source)).toContain("obfuscated-call:medium");
  });

  it.each([
    ["base64 through Buffer", 'const n = Buffer.from("Y2hpbGRfcHJvY2Vzcw==", "base64").toString();'],
    ["hex through Buffer", "const n = Buffer.from(hex, 'hex').toString();"],
    ["atob", 'const n = atob("Y2hpbGRfcHJvY2Vzcw==");'],
    ["character codes", "const n = String.fromCharCode(99, 104, 105);"],
  ])("flags %s as encoded-data", (_label, source) => {
    expect(categories(source)).toContain("encoded-data:medium");
  });

  it("raises the audit's red-team samples to high: concatenated module and method names", () => {
    expect(worst('const cp = require("child" + "_process");\ncp["ex" + "ec"]("id");')).toBe("high");
  });

  it("raises a hidden module that is then used to run a program to high, but not the call alone", () => {
    expect(worst('const cp = require("\\x63hild_process");\ncp.execSync("id");')).toBe("high");
    expect(worst("const r = require;\nconst cp = r(name);\ncp.spawn(\"sh\");")).toBe("high");
    expect(categories('worker.fork();\nre.exec("x");')).toEqual([]);
  });

  it("raises a base64-hidden module name to high", () => {
    const source = 'const m = require(Buffer.from("Y2hpbGRfcHJvY2Vzcw==", "base64").toString());\nm.execSync("id");';
    expect(categories(source)).toEqual(expect.arrayContaining(["dynamic-module:medium", "encoded-data:medium", "obfuscation:high"]));
  });

  it("does not raise signals far apart in a big file", () => {
    const source = `const m = require(name);\n${"const a = 1;\n".repeat(50)}const s = atob(x);\n`;
    expect(categories(source)).toEqual(["dynamic-module:medium", "encoded-data:medium"]);
  });

  it("catches Python's computed lookups and decoding, and raises them together", () => {
    expect(categories("fn = getattr(os, name)", "python")).toContain("obfuscated-call:medium");
    expect(categories("m = importlib.import_module(name)", "python")).toContain("obfuscated-call:medium");
    expect(worst('import base64, os\nname = base64.b64decode("c3lzdGVt").decode()\ngetattr(os, name)("id")', "python")).toBe("high");
  });
});

describe("obfuscation rules: ordinary code stays quiet", () => {
  it.each([
    ['const fs = require("fs");'],
    ['const fs = require( "fs" );'],
    ["const path = require('node:path');"],
    ['const m = await import("./plugin.js");'],
    ["const m = require(`./static-name`);"],
    ['const x = require.resolve("pkg");'],
    ["const value = obj[key];\nlist[i + 1] = row[col];"],
    ['const label = map["name"];'],
    ["type T = typeof import('vscode');"],
    ['const msg = "call require() or import() first";'],
    ["const features = [`width=${w}`, `height=${h}`];"],
    ["inc({ [`ext.${name}Count`]: 1 });"],
    ['const parts = ["a" + b, "c"];'],
    ["return [`start -> ${ref}`, ...lines];"],
    ["const store = window[location.key];"],
  ])("does not flag %s", (source) => {
    expect(categories(source)).toEqual([]);
  });

  it("does not flag a literal getattr or import_module in Python", () => {
    expect(categories('v = getattr(obj, "name")\nw = getattr(obj,  "other", None)\nm = importlib.import_module( "json" )', "python")).toEqual([]);
  });
});

describe("obfuscation rules: gaps that remain (documented in README Limits)", () => {
  it.each([
    ["a method looked up by a variable key", "const k = pick();\ncp[k]();"],
    ["a call through Reflect", "Reflect.apply(cp[k], cp, []);"],
    ["destructuring with a computed key", "const { [k]: run } = cp;\nrun();"],
  ])("does not see %s on its own", (_label, source) => {
    expect(worst(source)).toBe("clean");
  });
});

describe("scan budgets", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir("static-budget");
  });
  afterEach(() => removeDir(dir));

  it("stops a scan that runs out of time and says it is partial", () => {
    const scan = scanSource('eval(x);\n'.repeat(2_000), "js", "big.js", -1);
    expect(scan.complete).toBe(false);
  });

  it("keeps at most 25 findings per rule per file", () => {
    const findings = scanText('eval(x);\n'.repeat(1_000), "js");
    expect(findings.filter((f) => f.category === "dynamic-code")).toHaveLength(25);
  });

  it("skips a file over 2 MB and reports it as not read", () => {
    fs.writeFileSync(path.join(dir, "big.js"), `${"x".repeat(2 * 1024 * 1024)}\neval(x);\n`);
    fs.writeFileSync(path.join(dir, "small.js"), "const a = 1;\n");
    const result = analyzeServerSource("s", dir);
    expect(result.scanned).toBe(true);
    expect(result.reason).toMatch(/big\.js/);
    expect(result.summary).toMatch(/could not be read/);
  });
});
