import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeServerSource, scanText } from "./staticAnalyzer";
import { makeTempDir, removeDir } from "./testSupport";

const categories = (source: string, language: Parameters<typeof scanText>[1] = "js") =>
  scanText(source, language).map((f) => `${f.category}:${f.severity}`);

describe("scanText: false positives that used to be reported", () => {
  it("ignores RegExp#exec and exec in a file that does not load child_process", () => {
    expect(categories("const m = /a(b)/.exec(text);\nwhile ((m = re.exec(s))) {}")).toEqual([]);
    expect(categories("function exec(x) { return x; }\nexec(1);")).toEqual([]);
  });

  it("ignores the English word drop and lower-case sql-like words", () => {
    expect(categories('const msg = "Drop the file here";\nlist.drop(1);\nconst q = "select a color from the list";')).toEqual([]);
  });

  it("treats a documentation URL in a comment as nothing and in a string as info only", () => {
    expect(categories("// Docs: https://modelcontextprotocol.io/spec\nconst x = 1;")).toEqual([]);
    expect(categories('const help = "See https://modelcontextprotocol.io/spec";')).toEqual(["url-literal:info"]);
  });

  it("ignores credential words without a hardcoded value", () => {
    expect(categories('const apiKey = process.env.API_KEY;\nif (!secretKey) throw new Error("set your api key");')).toEqual(["env-access:medium"]);
  });

  it("ignores calls that are only in comments", () => {
    expect(categories('// const { exec } = require("child_process"); exec("rm -rf /")\n/* eval(code) */')).toEqual([]);
  });
});

describe("scanText: real findings", () => {
  it("reports child_process use", () => {
    expect(categories('const { exec } = require("node:child_process");\nexec("ls");')).toEqual(["shell-execution:critical", "shell-execution:high"]);
    expect(categories('import * as cp from "child_process";\ncp.spawnSync("git", ["status"]);')).toContain("shell-execution:critical");
  });

  it("reports network calls, SQL, dynamic code and hardcoded secrets", () => {
    expect(categories('await fetch("https://api.example.com/v1");')).toEqual(["outbound-network:medium", "url-literal:info"]);
    expect(categories('db.run("DROP TABLE users");')).toEqual(["database:medium"]);
    expect(categories("const f = new Function(body);")).toEqual(["dynamic-code:critical"]);
    expect(categories('const apiKey = "abcd1234efgh5678ijkl";')).toEqual(["hardcoded-credential:high"]);
  });

  it("uses each language's own patterns", () => {
    expect(categories('import subprocess\nsubprocess.run(["ls"])  # exec("x")', "python")).toEqual(["shell-execution:critical"]);
    expect(categories("exec(code)", "python")).toEqual(["dynamic-code:critical"]);
    expect(categories('cmd := exec.Command("ls")', "go")).toEqual(["shell-execution:critical"]);
    expect(categories('let out = Command::new("ls").output();', "rust")).toEqual(["shell-execution:critical"]);
  });

  it("reports the line in the original file", () => {
    const findings = scanText('/* a\n b */\nconst { exec } = require("child_process");\n\nexec("x");', "js");
    expect(findings.find((f) => f.severity === "critical")?.line).toBe(5);
  });
});

describe("analyzeServerSource", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir("static");
  });
  afterEach(() => removeDir(dir));

  it("reports a missing source as not scanned, not as low risk", () => {
    const result = analyzeServerSource("s", path.join(dir, "missing.js"));
    expect(result).toMatchObject({ scanned: false, riskLevel: "not-scanned" });
    expect(result.summary).toMatch(/^Not scanned: .*was not found/);
  });

  it("reports a folder with no source files as not scanned", () => {
    fs.writeFileSync(path.join(dir, "README.md"), "# hi");
    expect(analyzeServerSource("s", dir).riskLevel).toBe("not-scanned");
  });

  it("scans a folder, skips node_modules, and does not let URLs raise the risk", () => {
    fs.writeFileSync(path.join(dir, "index.js"), 'const help = "https://example.com/docs";\n');
    fs.mkdirSync(path.join(dir, "node_modules"));
    fs.writeFileSync(path.join(dir, "node_modules", "dep.js"), "eval(x)");
    const result = analyzeServerSource("s", dir);
    expect(result).toMatchObject({ scanned: true, riskLevel: "clean" });
    expect(result.summary).toBe("Scanned 1 file(s). No security concerns found. 1 external URL(s) noted.");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("names files it could not read", () => {
    fs.writeFileSync(path.join(dir, "ok.js"), "const a = 1;\n");
    const locked = path.join(dir, "locked.js");
    fs.writeFileSync(locked, "eval(x)");
    fs.chmodSync(locked, 0o000);
    const result = analyzeServerSource("s", dir);
    fs.chmodSync(locked, 0o600);
    expect(result.riskLevel).toBe("clean");
    expect(result.summary).toMatch(/1 file\(s\) or folder\(s\) could not be read/);
    expect(result.reason).toContain("locked.js");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("names folders it could not list", () => {
    fs.writeFileSync(path.join(dir, "ok.js"), "const a = 1;\n");
    const locked = path.join(dir, "locked");
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, "hidden.js"), "eval(x)");
    fs.chmodSync(locked, 0o000);
    const result = analyzeServerSource("s", dir);
    fs.chmodSync(locked, 0o700);
    expect(result.summary).toMatch(/1 file\(s\) or folder\(s\) could not be read/);
    expect(result.reason).toContain("locked");
  });
});
