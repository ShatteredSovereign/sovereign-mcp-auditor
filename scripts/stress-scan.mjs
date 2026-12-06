#!/usr/bin/env node
/**
 * Stress run for config discovery and the CLI scan (not part of CI; run by
 * hand after `npm run compile`). Builds hostile and oversized configs and
 * server sources in a temporary home folder and scans each in its own Node
 * process, printing the scan time and that process's peak resident memory
 * (worker threads included).
 *
 *   node scripts/stress-scan.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { runScan } = require("../out/scan.js");

const root = mkdtempSync(join(tmpdir(), "mcp-stress-"));
const home = join(root, "home");
const ws = join(root, "ws");
mkdirSync(ws, { recursive: true });
const write = (file, text) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};

// Child mode: scan the prepared folders once and report.
if (process.argv[2] === "--scan") {
  const [, , , childHome, childWs] = process.argv;
  const start = process.hrtime.bigint();
  const report = await runScan({ workspaceRoot: childWs, host: { platform: process.platform, home: childHome, env: {} } });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  const servers = report.configs.reduce((n, c) => n + c.servers.length, 0);
  const peakMiB = process.resourceUsage().maxRSS / 1024;
  console.log(`${ms.toFixed(0).padStart(6)} ms  peak RSS ${peakMiB.toFixed(0).padStart(4)} MiB  servers=${servers} problems=${report.problems.length}`);
  process.exit(0);
}

function measure(name, setup) {
  rmSync(home, { recursive: true, force: true });
  rmSync(join(ws, ".mcp.json"), { force: true });
  rmSync(join(ws, "srv"), { recursive: true, force: true });
  rmSync(join(ws, "srvdir"), { recursive: true, force: true });
  setup();
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--scan", home, ws], { encoding: "utf-8" });
  console.log(`${name.padEnd(58)} ${child.status === 0 ? child.stdout.trim() : `FAILED (${child.status}): ${child.stderr.trim().slice(0, 200)}`}`);
}
measure("baseline: empty machine", () => {});

const servers = (n, make) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, make(i)]));

measure("10,000 servers in ~/.claude.json (user scope)", () =>
  write(join(home, ".claude.json"), JSON.stringify({ mcpServers: servers(10_000, (i) => ({ command: "npx", args: ["-y", `pkg-${i}`] })) })));
measure("~/.claude.json padded to ~60 MiB of project history", () => {
  const projects = servers(3_000, () => ({ history: Array.from({ length: 200 }, (_, j) => ({ display: "x".repeat(80) + j })) }));
  projects[ws] = { mcpServers: { mine: { command: "uvx", args: ["m"] } } };
  write(join(home, ".claude.json"), JSON.stringify({ projects }));
});
measure("~/.claude.json over the 64 MiB cap (sparse file)", () => {
  write(join(home, ".claude.json"), "");
  truncateSync(join(home, ".claude.json"), 65 * 2 ** 20);
});
measure("JSONC nested 1,000,000 deep (Windsurf)", () => write(join(home, ".codeium", "windsurf", "mcp_config.json"), "[".repeat(1_000_000)));
measure("JSON5 with 10,000 servers and comments (OpenClaw)", () =>
  write(join(home, ".openclaw", "openclaw.json"), `{ mcp: { servers: {\n${Array.from({ length: 10_000 }, (_, i) => `  // server ${i}\n  s${i}: { command: 'uvx', args: ['p${i}'], },`).join("\n")}\n} } }`));
measure("JSON5 10 MB single-quoted string", () => write(join(home, ".openclaw", "openclaw.json"), `{ mcp: { servers: { a: { command: '${"a".repeat(10_000_000)}' } } } }`));
measure("YAML with 10,000 servers (Hermes)", () =>
  write(join(home, ".hermes", "config.yaml"), `mcp_servers:\n${Array.from({ length: 10_000 }, (_, i) => `  s${i}:\n    command: uvx\n    args: [p${i}, "--flag"]\n    env:\n      K: "v"`).join("\n")}\n`));
measure("YAML 1,000,000 '[' on one line", () => write(join(home, ".hermes", "config.yaml"), `mcp_servers: ${"[".repeat(1_000_000)}\n`));
measure("YAML 200,000-line indentation staircase", () => {
  let text = "mcp_servers:\n";
  for (let i = 1; i <= 200_000; i++) text += `${" ".repeat(Math.min(i, 300))}k${i}:\n`;
  write(join(home, ".hermes", "config.yaml"), text);
});
measure("YAML ReDoS-shaped scalars (digits/underscores, 1 MB)", () =>
  write(join(home, ".hermes", "config.yaml"), `mcp_servers:\n  a:\n    command: ${"1_".repeat(500_000)}x\n    args: [${"0".repeat(1_000_000)}.]\n`));
measure("YAML 5 MB of '#' and quotes on one line", () => write(join(home, ".hermes", "config.yaml"), `mcp_servers:\n  a: ${"' #".repeat(1_700_000)}\n`));
measure("project .mcp.json, 5,000 servers with local scripts", () => {
  for (let i = 0; i < 50; i++) write(join(ws, "srv", `s${i}.js`), 'const cp = require("child_process");\ncp.exec(x);\n'.repeat(100));
  write(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: servers(5_000, (i) => ({ command: "node", args: [`srv/s${i % 50}.js`] })) }));
});

const oneServer = (script) => write(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { s: { command: "node", args: [script] } } }));
const nearCap = 2 * 1024 * 1024 - 1024;
const sized = (unit) => unit.repeat(Math.floor(nearCap / unit.length));
for (const [name, text] of [
  ["server source: SELECT + 2 MB of spaces (old SQL rule: minutes)", `const q = "SELECT${" ".repeat(nearCap - 32)}";\n`],
  ["server source: 'token' repeated, 2 MB (old credential rule: quadratic)", sized("token")],
  ["server source: 2 MB of one-line minified calls", sized("a.b(c[d]);")],
  ["server source: 2 MB of require(x) + atob (hiding signals)", sized("require(x);atob(y);\n")],
  ["server source: 2 MB of random bytes", Buffer.from(Array.from({ length: nearCap }, (_, i) => (i * 2654435761) % 251)).toString("latin1")],
]) {
  measure(name, () => {
    write(join(ws, "srv", "s.js"), text);
    oneServer("srv/s.js");
  });
}
measure("server source: over the 2 MB cap (skipped, reported)", () => {
  write(join(ws, "srv", "s.js"), "x".repeat(3 * 1024 * 1024));
  oneServer("srv/s.js");
});
measure("server folder: 200 files of 100 KB hostile source", () => {
  for (let i = 0; i < 200; i++) write(join(ws, "srvdir", `f${i}.js`), `SELECT${" ".repeat(50_000)}${"token".repeat(10_000)}`);
  oneServer("srvdir");
});

rmSync(root, { recursive: true, force: true });
