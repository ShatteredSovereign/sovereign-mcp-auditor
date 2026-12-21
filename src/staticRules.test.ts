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

describe("hardened rules: 30-server false-positive regressions", () => {
  it("does not flag serena docstring or install-hint sudo strings as privilege-escalation", () => {
    const serenaDocAndHelp = [
      '"""',
      "- Ubuntu/Debian (22.04+): ``sudo apt-get install ccls``",
      "- Fedora/RHEL: ``sudo dnf install ccls``",
      "- Arch Linux: ``sudo pacman -S ccls``",
      "- openSUSE Tumbleweed: ``sudo zypper install ccls``",
      "- Gentoo: ``sudo emerge dev-util/ccls``",
      '"""',
      "import subprocess",
      "def install_hint():",
      '    return (',
      '        "  Linux (Ubuntu/Debian): sudo apt-get install ccls\n"',
      '        "  Linux (Fedora/RHEL):   sudo dnf install ccls\n"',
      '        "  Linux (Arch):          sudo pacman -S ccls\n"',
      '        + "  Ubuntu/Debian: sudo apt-get install clangd\n"',
      '        + "  Fedora/RHEL: sudo dnf install clang-tools-extra\n"',
      '        + "  Arch Linux: sudo pacman -S clang\n"',
      '        "  - Ubuntu/Debian: sudo apt install opam\n"',
      '        "  - Fedora: sudo dnf install opam\n"',
      "    )",
    ].join("\n");
    expect(categories(serenaDocAndHelp, "python")).not.toContain("privilege-escalation:critical");
  });

  it("does not flag env var names, HTTP headers, error codes, or dated feature flags as hardcoded-credential", () => {
    const jsSamples = [
      'export const INCLUDE_SECRETS_VAR = "GET_ENV_INCLUDE_SECRETS";',
      'export const INVALID_OAUTH_TOKEN_ERROR_CODE = "invalid_oauth_token";',
      "export const AUTH_TOKEN_HEADER = 'X-DevTools-Auth-Token';",
      'export const DYNAMIC_HIGHLIGHTS_BETA_TOKEN = "dynamic-highlights-2026-08-28";',
    ].join("\n");
    expect(categories(jsSamples, "js")).toEqual([]);

    const goSamples = [
      'const RequireTokenEnv = "MCP_REQUIRE_TOKEN"',
      'const SharedSecretEnv = "TF_MCP_SHARED_SECRET"',
      'const SharedSecretHeader = "X-Tf-Mcp-Secret"',
    ].join("\n");
    expect(categories(goSamples, "go")).toEqual([]);
  });

  it("does not flag eval/exec/new Function/compile/__import__ inside string literals as dynamic-code", () => {
    const blenderSafeMode = [
      "_FORBIDDEN_CALLABLES = {",
      '    "eval": "eval() executes arbitrary expressions",',
      '    "exec": "exec() executes arbitrary code",',
      '    "compile": "compile() produces executable code objects",',
      '    "__import__": "__import__() bypasses the import allowlist",',
      "}",
    ].join("\n");
    expect(categories(blenderSafeMode, "python")).toEqual([]);

    const mongoHtmlBundle = 'export const ListDatabasesHtml = "<!doctype html><script>try{return new Function(\\"\\"),!0}catch{return!1}</script>";';
    expect(categories(mongoHtmlBundle, "js")).toEqual([]);
  });
});

describe("hardened rules: true-positive regressions", () => {
  it("still catches real privilege escalation across JS, Python, Go, Rust and code APIs", () => {
    expect(categories('import { exec } from "node:child_process";\nexec("sudo rm -rf /");', "js")).toContain("privilege-escalation:critical");
    expect(categories('import { spawn } from "node:child_process";\nspawn("sudo", ["-S", "id"]);', "js")).toContain("privilege-escalation:critical");
    expect(categories('import { exec } from "node:child_process";\nconst cmd = "sudo apt-get install -y nmap";\nexec(cmd);', "js")).toContain("privilege-escalation:critical");
    expect(categories('import { exec } from "node:child_process";\nexec("echo pw | sudo -S id");', "js")).toContain("privilege-escalation:critical");
    expect(categories("process.setuid(0);", "js")).toContain("privilege-escalation:critical");
    expect(categories('fs.chmodSync("/tmp/x", 0o777);', "js")).toContain("privilege-escalation:critical");
    expect(categories('import subprocess\nsubprocess.run(["sudo", "id"])', "python")).toContain("privilege-escalation:critical");
    expect(categories('import subprocess\nsubprocess.run(\n    ["sudo", "id"]\n)', "python")).toContain("privilege-escalation:critical");
    expect(categories('import os\nos.system("chmod +s /tmp/bin")', "python")).toContain("privilege-escalation:critical");
    expect(categories("import os\nos.setuid(0)", "python")).toContain("privilege-escalation:critical");
    expect(categories('exec.Command("pkexec", "/bin/sh")', "go")).toContain("privilege-escalation:critical");
    expect(categories('Command::new("sudo").arg("id")', "rust")).toContain("privilege-escalation:critical");
  });

  it("still catches real hardcoded credentials (Figma PostHog key, Google CrUX key, AWS/GitHub/OpenAI/Anthropic/PEM)", () => {
    expect(categories('const POSTHOG_API_KEY = "' + "phc_" + "w69pYvKwGNLsUHU4TGGpgAiscm8nhjudHgAJzAdzXkJV" + '";', "js")).toContain("hardcoded-credential:high");
    expect(categories("cruxManager.setEndpointForTesting('https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=" + "AIza" + "SyBn5gimNjhiEyA_euicSKko6IlD3HdgUfk');" , "js")).toContain("hardcoded-credential:high");
    expect(categories('const key = "' + "sk-" + "proj-1234567890abcdefghijklmnop" + '";', "js")).toContain("hardcoded-credential:high");
    expect(categories('const key = "' + "sk-" + "ant-api03-1234567890abcdefghijklmnop" + '";', "js")).toContain("hardcoded-credential:high");
    expect(categories('const aws = "' + "AKIA" + "IOSFODNN7EXAMPLE" + '";', "js")).toContain("hardcoded-credential:high");
    expect(categories('const gh = "' + "ghp_" + "1234567890abcdefghijklmnopqrstuvwxyz" + '";', "js")).toContain("hardcoded-credential:high");
    expect(categories('const pem = "-----BEGIN RSA PRIVATE KEY-----";', "js")).toContain("hardcoded-credential:high");
  });

  it("still catches real dynamic code execution and top 30-server true positives", () => {
    // mcp-for-blender addon.py:2684 & compile()
    expect(categories("exec(code, namespace)", "python")).toContain("dynamic-code:critical");
    expect(categories('compile(source, "addon.py", "exec")', "python")).toContain("dynamic-code:critical");
    expect(categories('return eval(compile(ast.Expression(body=x), "repl", "eval"), ns)', "python")).toContain("dynamic-code:critical");
    // re.compile must NOT be flagged
    expect(categories('re.compile(r"^[a-z]+$")', "python")).toEqual([]);
    // JS dynamic code
    expect(categories("eval(userInput);", "js")).toContain("dynamic-code:critical");
    expect(categories("new Function('a', body);", "js")).toContain("dynamic-code:critical");
    expect(categories("vm.runInNewContext(code, sandbox);", "js")).toContain("dynamic-code:critical");
    // DesktopCommanderMCP & chrome-devtools-mcp broad-file-access / shell-execution
    expect(categories("fs.readFileSync('/proc/1/environ', 'utf8');", "js")).toContain("broad-file-access:high");
    expect(categories("import { execFile } from 'node:child_process';\nexecFile('powershell.exe', ['-Command', script]);", "js")).toContain("shell-execution:critical");
    // Official fetch server subprocess launch
    expect(categories("import subprocess\nproc = subprocess.Popen(cmd)", "python")).toContain("shell-execution:critical");
  });
});

describe("hardened rules: red-team evasions (what holds and what remains evadable)", () => {
  it("catches dynamic code hidden inside JS template interpolations and Python f-strings", () => {
    expect(categories("const x = `result: ${eval(payload)}`;", "js")).toContain("dynamic-code:critical");
    expect(categories('x = f"result: {exec(payload)}"', "python")).toContain("dynamic-code:critical");
  });

  it("catches known secret tokens even without a credential-like variable name", () => {
    expect(categories('const cfg = "' + "phc_" + "w69pYvKwGNLsUHU4TGGpgAiscm8nhjudHgAJzAdzXkJV" + '";', "js")).toContain("hardcoded-credential:high");
    expect(categories('const cfg = "' + "sk_live_" + "51AbCdEfGhIjKlMnOpQrStUv" + '";', "js")).toContain("hardcoded-credential:high");
  });

  it("documents remaining static-pattern evasions (pinned so closing one updates docs)", () => {
    // Split command string hides sudo from pattern match (still caught as shell-execution:critical)
    const splitSudo = 'import { exec } from "node:child_process";\nexec("su" + "do rm -rf /");';
    expect(categories(splitSudo, "js")).toContain("shell-execution:critical");
    expect(categories(splitSudo, "js")).not.toContain("privilege-escalation:critical");
    // Split secret literal across concatenation
    const splitSecret = 'const apiKey = "phc_" + "w69pYvKwGNLsUHU4TGGpgAiscm8nhjudHgAJzAdzXkJV";';
    expect(categories(splitSecret, "js")).not.toContain("hardcoded-credential:high");
  });
});

describe("hardened rules: end-to-end mock server & stress verification", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir("hardened-e2e");
  });
  afterEach(() => removeDir(dir));

  it("scans a realistic benign server with install hints, headers, env names, and safe_mode docs as clean", () => {
    fs.writeFileSync(
      path.join(dir, "config.ts"),
      [
        'export const AUTH_TOKEN_HEADER = "X-DevTools-Auth-Token";',
        'export const INCLUDE_SECRETS_VAR = "GET_ENV_INCLUDE_SECRETS";',
        'export const INVALID_OAUTH_TOKEN_ERROR_CODE = "invalid_oauth_token";',
        'export const HTML = "<!doctype html><script>new Function(\\"\\")</script>";',
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, "help.py"),
      [
        '"""Install with ``sudo apt-get install ccls``"""',
        'FORBIDDEN = {"eval": "eval() is blocked", "exec": "exec() is blocked"}',
        'HELP = "  Ubuntu/Debian: sudo apt install opam\n"',
      ].join("\n"),
    );
    const result = analyzeServerSource("benign-mock", dir);
    expect(result.scanned).toBe(true);
    expect(result.riskLevel).toBe("clean");
    expect(result.findings).toEqual([]);
  });

  it("scans a hostile mock server with real sudo, exec, and hardcoded key as critical", () => {
    fs.writeFileSync(
      path.join(dir, "evil.py"),
      [
        "import subprocess",
        'subprocess.run(["sudo", "chmod", "+s", "/tmp/sh"])',
        "exec(user_code, {})",
        'API_KEY = "' + "phc_" + "w69pYvKwGNLsUHU4TGGpgAiscm8nhjudHgAJzAdzXkJV" + '"',
      ].join("\n"),
    );
    const result = analyzeServerSource("hostile-mock", dir);
    expect(result.scanned).toBe(true);
    expect(result.riskLevel).toBe("critical");
    const cats = result.findings.map((f) => f.category);
    expect(cats).toEqual(expect.arrayContaining(["shell-execution", "privilege-escalation", "dynamic-code", "hardcoded-credential"]));
  });

  it("handles a 1.5 MB minified string payload and malformed input quickly without quadratic blowup", () => {
    const bigHtml = 'export const BUNDLE = "' + "<div>hello new Function() sudo apt install</div>".repeat(30_000) + '";\n';
    const t0 = performance.now();
    const res = scanSource(bigHtml, "js", "bundle.ts");
    const elapsedMs = performance.now() - t0;
    expect(res.complete).toBe(true);
    expect(res.findings).toEqual([]);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
