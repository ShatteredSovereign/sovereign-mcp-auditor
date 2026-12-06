import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpServerConfig } from "./configFile";
import type { ConfigScope } from "./configSources";
import { auditServer as auditWith, redactUrl, type AuditContext } from "./serverAudit";
import { createInThreadScanner } from "./sourceScanner";
import { makeTempDir, removeDir } from "./testSupport";

let dir: string;
beforeEach(() => {
  dir = makeTempDir("server-audit");
});
afterEach(() => removeDir(dir));

// The worker path is covered by sourceScanner.test.ts and the CLI play-test.
const auditServer = (entry: McpServerConfig, scope: ConfigScope, context: AuditContext) => auditWith(entry, scope, context, createInThreadScanner());

const server = (over: Partial<McpServerConfig>): McpServerConfig => ({ name: "s", transport: "stdio", source: "claude-code-project", raw: {}, path: [], ...over });

describe("auditServer", () => {
  it("scans a local server's script, resolved against the workspace", async () => {
    fs.writeFileSync(path.join(dir, "server.js"), 'const { exec } = require("child_process");\nexec(cmd);\n');
    const result = await auditServer(server({ command: "node", args: ["server.js"] }), "workspace", { workspaceRoot: dir, platform: process.platform });
    expect(result.riskLevel).toBe("critical");
    expect(result.sourcePath).toBe(path.join(dir, "server.js"));
  });

  it("does not scan a remote server, and never echoes URL credentials or query", async () => {
    const result = await auditServer(server({ transport: "http", url: "https://user:pw@x.example/mcp?token=abc#f" }), "global", { platform: "linux" });
    expect(result.riskLevel).toBe("not-scanned");
    expect(result.sourcePath).toBe("https://x.example/mcp");
    expect(JSON.stringify(result)).not.toMatch(/pw|abc/);
  });

  it("explains a package runner instead of guessing", async () => {
    expect((await auditServer(server({ command: "npx", args: ["-y", "pkg"] }), "workspace", { workspaceRoot: dir, platform: "linux" })).reason).toMatch(/npm registry/);
  });

  it("with confinement on, does not scan a workspace server whose source is outside the workspace", async () => {
    const outside = path.join(dir, "outside.js");
    fs.writeFileSync(outside, "eval(x)\n");
    const workspace = path.join(dir, "ws");
    fs.mkdirSync(workspace);
    const confined = await auditServer(server({ command: "node", args: ["../outside.js"] }), "workspace", { workspaceRoot: workspace, platform: process.platform, confineWorkspaceSources: true });
    expect(confined.riskLevel).toBe("not-scanned");
    expect(confined.reason).toMatch(/outside the workspace/);
    // The same server from a user-level file is the user's own choice, so it is scanned.
    const global = await auditServer(server({ command: "node", args: [outside] }), "global", { workspaceRoot: workspace, platform: process.platform, confineWorkspaceSources: true });
    expect(global.scanned).toBe(true);
  });

  it("redacts URLs and refuses non-URLs", () => {
    expect(redactUrl("http://a:b@h:8080/p?q=1")).toBe("http://h:8080/p");
    expect(redactUrl("not a url")).toBe("(not a valid URL)");
  });
});

describe("auditServer confinement edge cases", () => {
  it("applies confinement after resolving the entry's cwd", async () => {
    const workspace = path.join(dir, "ws");
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(dir, "s.js"), "eval(x)\n");
    const result = await auditServer(server({ command: "node", args: ["s.js"], raw: { cwd: ".." } }), "workspace", { workspaceRoot: workspace, platform: process.platform, confineWorkspaceSources: true });
    expect(result.reason).toMatch(/outside the workspace/);
  });

  it.skipIf(process.platform === "win32")("does not follow a linked folder inside the workspace that points outside", async () => {
    const workspace = path.join(dir, "ws");
    const outside = path.join(dir, "elsewhere");
    fs.mkdirSync(workspace);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "s.js"), "eval(x)\n");
    fs.symlinkSync(outside, path.join(workspace, "lib"));
    const result = await auditServer(server({ command: "node", args: ["lib/s.js"] }), "workspace", { workspaceRoot: workspace, platform: process.platform, confineWorkspaceSources: true });
    expect(result.reason).toMatch(/outside the workspace/);
  });
});
