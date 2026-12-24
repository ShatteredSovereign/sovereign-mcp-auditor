#!/usr/bin/env node
/**
 * End-to-end test of the packaged extension, the way a new user installs it.
 *
 *   1. Package the extension with `vsce` (or use AUDITOR_E2E_VSIX).
 *   2. Download VS Code (VSCODE_VERSION, default "stable") and install the
 *      .vsix into an empty extensions folder with `code --install-extension`.
 *   3. Open a throwaway workspace whose `.cursor/mcp.json` lists a mock MCP
 *      server, with HOME pointed at a temporary folder so no real config on
 *      this machine is read or rewritten.
 *   4. Run test/e2e/driver inside that VS Code: enable monitoring, hold an MCP
 *      session through the proxy, open the Traffic Inspector, disable.
 *   5. Meanwhile, attach over the Chrome DevTools Protocol, check what the
 *      Traffic Inspector webviews and the status bar actually render, expand
 *      a call, and save screenshots.
 *
 * Needs a display: on Linux without one, run it under `xvfb-run -a`.
 * Usage: npm run test:e2e   (artifacts in test/e2e/artifacts/)
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } from "@vscode/test-electron";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const artifacts = process.env.AUDITOR_E2E_ARTIFACTS ?? join(here, "artifacts");
const debugPort = Number(process.env.AUDITOR_E2E_CDP_PORT ?? 9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const startedAt = Date.now();
/** Progress line with seconds since start, so a stuck CI run shows where it stopped. */
const log = (message) => console.log(`[e2e +${Math.round((Date.now() - startedAt) / 1000)}s] ${message}`);

/** Reject if `promise` takes longer than `ms`: a DevTools call into a throttled window can otherwise wait forever. */
function within(ms, promise, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Whole-run limit (default 10 minutes): print what finished, then fail instead of hanging the CI job. */
const WATCHDOG_MS = Number(process.env.AUDITOR_E2E_TIMEOUT_MS ?? 10 * 60 * 1000);

function sh(cmd, args, options = {}) {
  console.log(`$ ${[cmd, ...args].join(" ")}`);
  // On Windows `npx` and VS Code's `code` CLI are .cmd files, which need a shell.
  const result = spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32", ...options });
  if (result.status !== 0) throw new Error(`${cmd} exited with ${String(result.status)}`);
}

async function waitForFile(file, timeoutMs, stop = () => false) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file)) {
    if (stop()) throw new Error(`gave up waiting for ${file}: the test run ended`);
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`);
    await sleep(200);
  }
}

/** Every frame on every page of the VS Code window, including webview frames. */
async function allFrames(browser) {
  const frames = [];
  for (const context of browser.contexts()) for (const page of context.pages()) frames.push(...page.frames());
  return frames;
}

/** Find the webview frames that hold the Traffic Inspector. */
async function inspectorFrames(browser) {
  const found = [];
  for (const frame of await allFrames(browser)) {
    const hasList = await within(5000, frame.evaluate(() => Boolean(document.getElementById("traffic-list"))), "frame check").catch(() => false);
    if (hasList) found.push(frame);
  }
  return found;
}

/** Before any traffic: the sidebar must say what is monitored, not sit blank. */
async function checkIdleUi(outDir) {
  const checks = [];
  log("connecting over DevTools");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, { timeout: 30000 });
  try {
    let text = "";
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !/Monitoring e2e-mock, e2e-vscode/.test(text)) {
      for (const frame of await inspectorFrames(browser)) {
        text = await within(5000, frame.evaluate(() => document.body.innerText), "sidebar text").catch(() => "");
        if (/Monitoring e2e-mock, e2e-vscode/.test(text)) break;
      }
      await sleep(300);
    }
    checks.push({ name: "before any traffic, the sidebar says which servers are monitored (both config files)", ok: /Monitoring e2e-mock, e2e-vscode\. No calls recorded yet\./.test(text), detail: text.replace(/\s+/g, " ").slice(0, 200) });
    const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes("workbench"));
    if (page) await within(20000, page.screenshot({ path: join(outDir, "vscode-window-waiting.png") }), "screenshot").catch((err) => log(String(err)));
  } finally {
    await browser.close().catch(() => {});
  }
  return checks;
}

/** Check the rendered UI and save screenshots. Returns a list of {name, ok, detail}. */
async function checkUi(outDir) {
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  log("connecting over DevTools");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, { timeout: 30000 });
  try {
    const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes("workbench"));
    check("VS Code window reachable over DevTools", page, page?.url());
    if (!page) return checks;

    let frames = [];
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      frames = await inspectorFrames(browser);
      if (frames.length >= 2) break;
      await sleep(500);
    }
    check("Traffic Inspector webviews rendered (sidebar + editor tab)", frames.length >= 2, `${frames.length} found`);

    for (const [index, frame] of frames.entries()) {
      const label = index === 0 ? "first" : "second";
      await frame.waitForFunction(() => document.querySelectorAll(".traffic-entry").length > 0, null, { timeout: 15000 }).catch(() => {});
      const state = await within(10000, frame.evaluate(() => ({
        entries: document.querySelectorAll(".traffic-entry").length,
        methods: [...document.querySelectorAll(".call-method")].map((e) => e.textContent),
        servers: [...document.querySelectorAll(".call-server")].map((e) => e.textContent),
        errorDots: document.querySelectorAll(".traffic-entry .call-dot.error, .traffic-entry .call-dot.err").length,
        health: [...document.querySelectorAll(".server-row")].map((e) => e.textContent.trim().replace(/\s+/g, " ")),
        emptyVisible: getComputedStyle(document.getElementById("empty-state")).display !== "none",
        text: document.body.innerText.slice(0, 2000),
      })), `${label} inspector state`);
      writeFileSync(join(outDir, `inspector-${label}.json`), JSON.stringify(state, null, 2));
      check(`${label} inspector lists the proxied calls`, state.entries >= 7 && state.methods.includes("tools/call") && state.methods.includes("tools/list"), `${state.entries} entries: ${state.methods.join(", ")}`);
      check(`${label} inspector names the server`, state.servers.every((s) => s === "e2e-mock") && state.servers.length > 0, state.servers.slice(0, 3).join(", "));
      check(`${label} inspector marks the failed call`, state.errorDots >= 1, `${state.errorDots} error rows`);
      check(`${label} inspector shows server health`, state.health.some((h) => h.includes("e2e-mock")), state.health.join(" | "));
      check(`${label} inspector hides the empty state`, !state.emptyVisible);
      // Static analysis found the script after "node" (not the last argument) and scanned it.
      const scan = state.health.find((h) => /^e2e-mock \S+ · (Scanned|Not scanned)/.test(h)) ?? "";
      check(`${label} inspector shows the mock server's script was scanned`, /Scanned 1 file\(s\)/.test(scan), scan.slice(0, 200));

      const failRow = frame.locator(".traffic-entry").filter({ hasText: "tools/call" }).last();
      await failRow.click({ timeout: 10000 }).catch(() => {});
      await sleep(300);
      const detail = await within(10000, frame.evaluate(() => [...document.querySelectorAll(".call-detail")].find((d) => d.offsetParent !== null)?.innerText ?? ""), "call detail").catch(() => "");
      check(`${label} inspector expands a call to show request and response`, /request params/i.test(detail) && /response/i.test(detail), detail.slice(0, 160).replace(/\s+/g, " "));
    }

    const statusText = await within(10000, page.evaluate(() => document.querySelector(".statusbar")?.innerText ?? ""), "status bar").catch(() => "");
    check("status bar shows the MCP call count", /MCP \d+|MCP \d+ err/.test(statusText), statusText.replace(/\s+/g, " ").slice(0, 200));
    const shot = await within(20000, page.screenshot({ path: join(outDir, "vscode-window.png") }), "screenshot").then(() => "", (err) => String(err));
    check("screenshot saved", !shot, shot || join(outDir, "vscode-window.png"));
  } finally {
    await browser.close().catch(() => {});
  }
  return checks;
}

/**
 * Environment that points every per-user location the auditor reads (home,
 * and on Windows the profile and roaming app data) at `home`, so the run never
 * reads or rewrites an MCP config that belongs to the machine's real user.
 */
function isolatedHomeEnv(home) {
  const env = { HOME: home };
  if (process.platform === "win32") {
    env.USERPROFILE = home;
    env.APPDATA = join(home, "AppData", "Roaming");
    mkdirSync(env.APPDATA, { recursive: true });
  }
  return env;
}

/**
 * Leave behind what a window that monitored a config and then crashed leaves:
 * a rewritten file, its backup, and a session journal whose process is gone.
 * The auditor must put the file back when it activates.
 */
function plantEndedSession(work, userDataDir) {
  const storage = join(userDataDir, "User", "globalStorage", "tylertolbert.sovereign-mcp-auditor");
  mkdirSync(join(storage, "backups"), { recursive: true });
  mkdirSync(join(storage, "sessions"), { recursive: true });
  mkdirSync(join(work, "crashed"), { recursive: true });
  const original = JSON.stringify({ mcpServers: { crashed: { command: "uvx", args: ["crashed-server"] } } }, null, 2) + "\n";
  const rewritten = JSON.stringify({
    mcpServers: {
      crashed: {
        command: "node",
        args: ["/gone/src/mcpProxy.js", "--server", "crashed", "--ipc", "/tmp/gone.sock", "--", "uvx", "crashed-server"],
        _sovereign_original: { command: "uvx", args: ["crashed-server"] },
      },
    },
  }, null, 2) + "\n";
  const file = join(work, "crashed", "mcp.json");
  const backupPath = join(storage, "backups", "cursor-mcp-backup-e2e.json");
  writeFileSync(file, rewritten);
  writeFileSync(backupPath, original);
  writeFileSync(join(work, "crashed", "original.json"), original);
  // A pid that is certainly not running: a process that has already exited.
  const deadPid = spawnSync(process.execPath, ["-e", "0"]).pid;
  writeFileSync(join(storage, "sessions", `${deadPid}.json`), JSON.stringify({
    version: 1,
    pid: deadPid,
    startedAt: new Date().toISOString(),
    ipcPath: "/tmp/gone.sock",
    files: [{ path: file, source: "cursor-mcp", backupPath, writtenHash: createHash("sha256").update(rewritten, "utf8").digest("hex") }],
  }));
  return { file, original: join(work, "crashed", "original.json") };
}

async function main() {
  rmSync(artifacts, { recursive: true, force: true });
  mkdirSync(artifacts, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "auditor-e2e-"));
  const home = join(work, "home");
  const extensionsDir = join(work, "extensions");
  const userDataDir = join(work, "user-data");
  const workspace = join(work, "workspace");
  for (const dir of [home, extensionsDir, join(userDataDir, "User"), join(workspace, ".cursor"), join(workspace, ".vscode")]) mkdirSync(dir, { recursive: true });

  try {
    let vsix = process.env.AUDITOR_E2E_VSIX;
    if (!vsix) {
      vsix = join(work, "auditor.vsix");
      sh(process.execPath, [join(repoRoot, "scripts", "package-vsix.mjs"), "--out", vsix], { cwd: repoRoot });
    }

    log("downloading VS Code");
    const vscodeExecutablePath = await downloadAndUnzipVSCode(process.env.VSCODE_VERSION ?? "stable");
    const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath);
    sh(cli, [...cliArgs.filter((a) => !a.startsWith("--extensions-dir") && !a.startsWith("--user-data-dir")), `--extensions-dir=${extensionsDir}`, `--user-data-dir=${userDataDir}`, "--install-extension", vsix], { env: { ...process.env, ...isolatedHomeEnv(home) } });

    writeFileSync(
      join(workspace, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { "e2e-mock": { command: "node", args: [join(here, "mock-mcp-server.js")], env: { E2E_FLAG: "1" } } } }, null, 2) + "\n",
    );
    // VS Code's own format: `servers`, `type`, comments and a trailing comma.
    writeFileSync(
      join(workspace, ".vscode", "mcp.json"),
      [
        "{",
        "  // A second server, in VS Code's mcp.json format",
        '  "servers": {',
        `    "e2e-vscode": { "type": "stdio", "command": "node", "args": [${JSON.stringify(join(here, "mock-mcp-server.js"))}] },`,
        "  },",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(userDataDir, "User", "settings.json"),
      JSON.stringify({
        "workbench.startupEditor": "none",
        "security.workspace.trust.enabled": false,
        "update.mode": "none",
        // The driver cannot click a modal dialog; the files it would list are checked instead.
        "sovereign-mcp-auditor.confirmBeforeRewrite": false,
        // VS Code starts servers from .vscode/mcp.json on its own (seen on the Windows runner), which
        // would add traffic before the idle checks. The driver starts every session itself instead.
        "chat.mcp.access": "none",
        "chat.mcp.enabled": false,
        "chat.mcp.autostart": "never",
        "chat.mcp.discovery.enabled": false,
      }),
    );
    // A user-level server: with the default scope it must be read but never rewritten.
    const userMcp = join(userDataDir, "User", "mcp.json");
    writeFileSync(userMcp, JSON.stringify({ servers: { "e2e-user": { command: "node", args: ["user-level.js"] } } }, null, 2) + "\n");
    const crashed = plantEndedSession(work, userDataDir);

    log("installed the .vsix; launching VS Code");
    // If the driver has not reached the first UI check a minute in, save the screen (macOS) while VS Code is still up.
    const SLOW_START_WATCHDOG_MS = 60_000;
    const slowStart = setTimeout(() => {
      if (existsSync(join(artifacts, "ready-for-idle-ui"))) return;
      log("driver has not reached the first UI check after 60 s; saving the screen");
      captureStuckState();
    }, SLOW_START_WATCHDOG_MS);
    slowStart.unref();
    let testsFinished = false;
    /** Wait for the driver's signal, run `checks`, record them, and release the driver. */
    const handOff = async (signal, checks, resultFile, doneFile) => {
      try {
        await waitForFile(join(artifacts, signal), 180000, () => testsFinished);
        log(`driver signalled ${signal}`);
        writeFileSync(join(artifacts, resultFile), JSON.stringify(await checks(artifacts), null, 2));
      } catch (err) {
        writeFileSync(join(artifacts, resultFile), JSON.stringify([{ name: `UI checks ran (${signal})`, ok: false, detail: String(err?.stack ?? err) }], null, 2));
      } finally {
        writeFileSync(join(artifacts, doneFile), "");
      }
    };
    const ui = (async () => {
      await handOff("ready-for-idle-ui", checkIdleUi, "ui-idle.json", "idle-ui-done");
      await handOff("ready-for-ui", checkUi, "ui.json", "ui-done");
    })();

    let runError;
    try {
      await runTests({
        vscodeExecutablePath,
        extensionDevelopmentPath: join(here, "driver"),
        extensionTestsPath: join(here, "driver", "index.js"),
        launchArgs: [
          workspace,
          `--extensions-dir=${extensionsDir}`,
          `--user-data-dir=${userDataDir}`,
          `--remote-debugging-port=${String(debugPort)}`,
          "--disable-workspace-trust",
          // CI runners (Ubuntu 24.04) block the Chromium sandbox's user namespaces.
          "--no-sandbox",
          "--skip-welcome",
          "--skip-release-notes",
          // Hidden or occluded windows on CI (macOS especially) otherwise get their timers and rendering throttled.
          "--disable-renderer-backgrounding",
          "--disable-background-timer-throttling",
          "--disable-backgrounding-occluded-windows",
          // macOS: without this, VS Code asks for Keychain access ("Code Safe Storage") in a system
          // dialog nobody can answer on CI, and the extension host waits on it forever.
          ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
        ],
        extensionTestsEnv: {
          ...isolatedHomeEnv(home),
          AUDITOR_E2E_OUT: artifacts,
          AUDITOR_E2E_EXTENSIONS_DIR: extensionsDir,
          AUDITOR_E2E_USER_MCP: userMcp,
          AUDITOR_E2E_CRASHED: crashed.file,
          AUDITOR_E2E_CRASHED_ORIGINAL: crashed.original,
        },
      });
    } catch (err) {
      runError = err;
    }
    testsFinished = true;
    log(`VS Code exited${runError ? ` (${String(runError)})` : ""}`);
    await ui;

    const results = [
      ...(existsSync(join(artifacts, "results.json")) ? JSON.parse(readFileSync(join(artifacts, "results.json"), "utf8")) : []),
      ...["ui-idle.json", "ui.json"].flatMap((file) => (existsSync(join(artifacts, file)) ? JSON.parse(readFileSync(join(artifacts, file), "utf8")) : [])),
    ];
    for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.name}${r.detail ? `\n       ${String(r.detail).split("\n")[0]}` : ""}`);
    const failed = results.filter((r) => !r.ok).length;
    if (runError || failed > 0 || results.length === 0) {
      console.error(`\ne2e: FAILED (${failed} failed check(s)${runError ? `; ${String(runError)}` : ""}). Artifacts: ${artifacts}`);
      process.exitCode = 1;
    } else {
      console.log(`\ne2e: passed (${results.length} checks). Screenshots and details: ${artifacts}`);
    }
  } finally {
    if (!process.env.AUDITOR_E2E_KEEP) rmSync(work, { recursive: true, force: true });
  }
}

/** Print the driver's results so far; used when the run is stopped by the watchdog. */
function printPartialResults() {
  for (const file of ["results.json", "ui-idle.json", "ui.json"]) {
    const full = join(artifacts, file);
    if (existsSync(full)) console.error(`${file}: ${readFileSync(full, "utf8")}`);
    else console.error(`${file}: not written`);
  }
}

/** On a stuck run, save what the screen and the process list look like, for the uploaded artifacts. */
function captureStuckState() {
  const step = join(artifacts, "current-step.txt");
  console.error(`current step: ${existsSync(step) ? readFileSync(step, "utf8").trim() : "(none recorded)"}`);
  if (process.platform === "darwin") spawnSync("screencapture", ["-x", join(artifacts, "watchdog-screen.png")], { timeout: 10000 });
  if (process.platform !== "win32") {
    const ps = spawnSync("ps", ["-axo", "pid,ppid,pcpu,etime,command"], { encoding: "utf8", timeout: 10000 });
    const lines = (ps.stdout ?? "").split("\n").filter((l) => /Code|Electron|node|mcp/i.test(l));
    console.error(lines.map((l) => l.slice(0, 240)).join("\n"));
  }
}

const watchdog = setTimeout(() => {
  log(`e2e: FAILED: still running after ${WATCHDOG_MS} ms; stopping. Results so far:`);
  printPartialResults();
  captureStuckState();
  process.exit(1);
}, WATCHDOG_MS);
watchdog.unref();

await main();
clearTimeout(watchdog);
