/**
 * Runs inside the VS Code extension host (via @vscode/test-electron) next to
 * the auditor installed from its .vsix. It does what a user and their AI tool
 * would do, and records each step in `results.json` for the runner:
 *
 * 1. Wait for the installed auditor to activate, and check it restored a
 *    config left rewritten by a window that crashed. Run Enable Monitoring.
 * 2. Check that `.cursor/mcp.json` and `.vscode/mcp.json` (VS Code's own
 *    format, with comments) now launch the bundled proxy, that the user-level
 *    mcp.json was left alone (default scope), and that nothing was written to
 *    the workspace's .vscode/settings.json.
 * 3. Launch the rewritten server command exactly as an AI tool would, hold an
 *    MCP session through the proxy, and compare every response with the same
 *    session held against the server directly.
 * 4. Open the Traffic Inspector before any traffic, and again (sidebar view
 *    and editor tab) after it, handing over to the runner each time; the
 *    runner inspects the rendered webviews over the Chrome DevTools Protocol.
 * 5. Run Disable Monitoring and check both configs are restored byte for byte.
 * 6. With no server in scope, Enable Monitoring goes passive; a config added
 *    afterwards is picked up by the next Enable Monitoring.
 */
"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

const EXTENSION_ID = "tylertolbert.sovereign-mcp-auditor";
const outDir = process.env.AUDITOR_E2E_OUT;
const steps = [];

function record(name, ok, detail = "") {
  steps.push({ name, ok, detail });
  fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(steps, null, 2));
}

/** A step that has not finished after this long fails, so a hang names the step it happened in. */
const STEP_TIMEOUT_MS = 90000;

async function step(name, fn) {
  fs.writeFileSync(path.join(outDir, "current-step.txt"), `${new Date().toISOString()} ${name}\n`);
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`step did not finish within ${STEP_TIMEOUT_MS} ms`)), STEP_TIMEOUT_MS);
    });
    const detail = await Promise.race([fn(), timeout]);
    record(name, true, detail ?? "");
  } catch (err) {
    record(name, false, String(err && err.stack ? err.stack : err));
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(100);
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
}

/** The MCP session both runs replay: [method, params] per request. */
const SESSION = [
  ["initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } }],
  ["tools/list", {}],
  ["tools/call", { name: "echo", arguments: { text: "hello <b>&amp; \"quotes\" 👋" } }],
  ["tools/call", { name: "big", arguments: { size: 300000 } }],
  ["tools/call", { name: "slow", arguments: { ms: 1200 } }],
  ["tools/call", { name: "fail", arguments: {} }],
  ["ping", {}],
];

/**
 * Launch `command args` as an MCP client would and replay SESSION.
 * Returns the raw response lines, in order.
 */
async function runSession(command, args, env) {
  const child = spawn(command, args, { env: { ...process.env, ...(env ?? {}) }, stdio: ["pipe", "pipe", "pipe"] });
  const lines = [];
  let buffer = Buffer.alloc(0);
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let newline;
    while ((newline = buffer.indexOf(10)) !== -1) {
      lines.push(buffer.subarray(0, newline).toString("utf8"));
      buffer = buffer.subarray(newline + 1);
    }
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  try {
    let id = 0;
    for (const [method, params] of SESSION) {
      id += 1;
      write({ id, method, params });
      if (method === "initialize") write({ method: "notifications/initialized" });
      await waitFor(() => lines.length >= id, 15000, `response to ${method} (stderr: ${stderr.slice(-500)})`);
    }
    return lines;
  } finally {
    child.stdin.end();
    child.kill();
  }
}

function waitForFile(file, timeoutMs) {
  return waitFor(() => fs.existsSync(file), timeoutMs, path.basename(file));
}

async function run() {
  const workspace = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const mcpJson = path.join(workspace, ".cursor", "mcp.json");
  const originalText = fs.readFileSync(mcpJson, "utf8");
  const original = JSON.parse(originalText).mcpServers["e2e-mock"];
  const vscodeMcpJson = path.join(workspace, ".vscode", "mcp.json");
  const vscodeOriginalText = fs.readFileSync(vscodeMcpJson, "utf8");
  let proxied;

  await step("installed auditor is present and activates", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext, `${EXTENSION_ID} is not installed`);
    assert.ok(
      ext.extensionPath.startsWith(process.env.AUDITOR_E2E_EXTENSIONS_DIR),
      `expected the .vsix install, got ${ext.extensionPath}`,
    );
    await ext.activate();
    assert.ok(fs.existsSync(path.join(ext.extensionPath, "src", "mcpProxy.js")), "proxy script missing from the install");
    return `${ext.packageJSON.version} at ${ext.extensionPath}`;
  });

  await step("a config left rewritten by a crashed window is restored on activation", async () => {
    const expected = fs.readFileSync(process.env.AUDITOR_E2E_CRASHED_ORIGINAL, "utf8");
    await waitFor(() => fs.readFileSync(process.env.AUDITOR_E2E_CRASHED, "utf8") === expected, 15000, "the crashed session's file to be restored");
  });

  const userMcp = process.env.AUDITOR_E2E_USER_MCP;
  const userMcpText = fs.readFileSync(userMcp, "utf8");
  const workspaceSettings = path.join(workspace, ".vscode", "settings.json");

  await step("Enable Monitoring rewrites .cursor/mcp.json to launch the proxy", async () => {
    await vscode.commands.executeCommand("sovereign-mcp-auditor.enableMonitoring");
    const config = JSON.parse(fs.readFileSync(mcpJson, "utf8"));
    proxied = config.mcpServers["e2e-mock"];
    assert.equal(proxied.command, "node");
    assert.ok(proxied.args[0].endsWith(path.join("src", "mcpProxy.js")), proxied.args[0]);
    assert.ok(fs.existsSync(proxied.args[0]), "rewritten config points at a proxy that does not exist");
    return JSON.stringify(proxied.args.slice(1));
  });

  await step("Enable Monitoring rewrites .vscode/mcp.json and keeps its comments", async () => {
    const text = fs.readFileSync(vscodeMcpJson, "utf8");
    assert.ok(text.includes("// A second server, in VS Code's mcp.json format"), "comment lost");
    const entry = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1")).servers["e2e-vscode"];
    assert.equal(entry.command, "node");
    assert.equal(entry.type, "stdio");
    assert.ok(entry.args[0].endsWith(path.join("src", "mcpProxy.js")), entry.args[0]);
    const separator = entry.args.indexOf("--");
    assert.ok(separator > 0, `no -- in ${JSON.stringify(entry.args)}`);
    // The original command and arguments follow "--" exactly as written in the file.
    const written = JSON.parse(vscodeOriginalText.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1")).servers["e2e-vscode"];
    assert.deepEqual(entry.args.slice(separator + 1), [written.command, ...written.args]);
    return JSON.stringify(entry.args.slice(1));
  });

  await step("the user-level mcp.json is read but not rewritten with the default scope", async () => {
    assert.equal(fs.readFileSync(userMcp, "utf8"), userMcpText);
  });

  await step("Enable Monitoring writes nothing to the workspace's .vscode/settings.json", async () => {
    assert.ok(!fs.existsSync(workspaceSettings), `${workspaceSettings} was created`);
  });

  await step("Traffic Inspector sidebar opens before any traffic", async () => {
    await vscode.commands.executeCommand("sovereign-mcp-auditor.panel.focus");
  });
  fs.writeFileSync(path.join(outDir, "ready-for-idle-ui"), "");
  await waitForFile(path.join(outDir, "idle-ui-done"), 120000);

  await step("responses through the proxy are byte-identical to the direct server", async () => {
    const direct = await runSession(original.command, original.args, original.env);
    const viaProxy = await runSession(proxied.command, proxied.args, proxied.env);
    assert.equal(viaProxy.length, direct.length);
    for (let i = 0; i < direct.length; i++) {
      assert.equal(viaProxy[i], direct[i], `response ${i + 1} (${SESSION[i][0]}) differs through the proxy`);
    }
    return `${direct.length} responses, largest ${Math.max(...direct.map((l) => l.length))} chars`;
  });

  await step("Traffic Inspector opens in an editor tab", async () => {
    await vscode.commands.executeCommand("sovereign-mcp-auditor.openPanel");
    await sleep(1500);
  });

  // Hand over to the runner for the DevTools checks, then wait for it.
  fs.writeFileSync(path.join(outDir, "ready-for-ui"), "");
  await waitForFile(path.join(outDir, "ui-done"), 120000);

  await step("Disable Monitoring restores .cursor/mcp.json byte for byte", async () => {
    await vscode.commands.executeCommand("sovereign-mcp-auditor.disableMonitoring");
    assert.equal(fs.readFileSync(mcpJson, "utf8"), originalText);
  });

  await step("Disable Monitoring restores .vscode/mcp.json byte for byte", async () => {
    assert.equal(fs.readFileSync(vscodeMcpJson, "utf8"), vscodeOriginalText);
  });

  await step("Disable Monitoring leaves no settings file in the workspace", async () => {
    assert.ok(!fs.existsSync(workspaceSettings), `${workspaceSettings} was created`);
  });

  // Found by the 0.1.6 play test: with nothing in scope, Enable Monitoring went "passive" and then
  // ignored every later Enable, so a config added afterwards was never monitored.
  await step("Enable Monitoring with no server in scope waits, then picks up a config added afterwards", async () => {
    const away = [mcpJson, vscodeMcpJson];
    for (const file of away) fs.renameSync(file, file + ".away");
    try {
      await vscode.commands.executeCommand("sovereign-mcp-auditor.enableMonitoring");
      assert.equal(fs.readFileSync(userMcp, "utf8"), userMcpText);
      fs.renameSync(mcpJson + ".away", mcpJson);
      await vscode.commands.executeCommand("sovereign-mcp-auditor.enableMonitoring");
      const entry = JSON.parse(fs.readFileSync(mcpJson, "utf8")).mcpServers["e2e-mock"];
      assert.ok(entry.args[0].endsWith(path.join("src", "mcpProxy.js")), "Enable Monitoring did nothing after passive mode");
      await vscode.commands.executeCommand("sovereign-mcp-auditor.disableMonitoring");
      assert.equal(fs.readFileSync(mcpJson, "utf8"), originalText);
    } finally {
      for (const file of away) if (fs.existsSync(file + ".away")) fs.renameSync(file + ".away", file);
    }
  });
}

module.exports = { run };
