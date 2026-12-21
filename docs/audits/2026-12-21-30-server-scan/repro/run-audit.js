#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const WORKDIR = process.env.WORKDIR || path.resolve(__dirname, "work");
const REPOS_DIR = process.env.REPOS_DIR || path.join(WORKDIR, "repos");
const SCANNER_CLI = process.env.SCANNER_CLI || path.join(WORKDIR, "sovereign-mcp-auditor", "out", "cli.js");
const UNITS_PATH = path.join(__dirname, "units.json");

fs.mkdirSync(WORKDIR, { recursive: true });
const units = JSON.parse(fs.readFileSync(UNITS_PATH, "utf8"));
const byDir = {};
for (const u of units) (byDir[u.dir] ??= []).push(u);

const out = { units: [], runs: [] };
for (const [dir, us] of Object.entries(byDir)) {
  const ws = path.join(REPOS_DIR, dir);
  fs.mkdirSync(path.join(ws, ".cursor"), { recursive: true });
  const mcp = { mcpServers: {} };
  for (const u of us) {
    mcp.mcpServers["audit:" + u.name] = { command: "node", args: [u.src === "." ? "." : u.src] };
  }
  fs.writeFileSync(path.join(ws, ".cursor", "mcp.json"), JSON.stringify(mcp, null, 1));
  const t0 = Date.now();
  const r = cp.spawnSync("node", [SCANNER_CLI, "scan", "--json", "--no-global", "--workspace", ws], {
    maxBuffer: 1 << 30,
    encoding: "utf8",
  });
  out.runs.push({ dir, exit: r.status, ms: Date.now() - t0, stderr: (r.stderr || "").slice(0, 500) });
  let rep;
  try {
    rep = JSON.parse(r.stdout);
  } catch (e) {
    out.runs[out.runs.length - 1].parseError = String(e);
    continue;
  }
  for (const c of rep.configs) {
    for (const s of c.servers) {
      if (!s.name.startsWith("audit:")) continue;
      const u = us.find((x) => "audit:" + x.name === s.name);
      out.units.push({
        ...u,
        configFile: c.filePath,
        harness: c.harness,
        riskLevel: s.riskLevel,
        summary: s.summary,
        sourcePath: s.sourcePath,
        findings: s.findings,
      });
    }
  }
}

fs.writeFileSync(path.join(WORKDIR, "raw-cli.json"), JSON.stringify(out));
console.log("Runs:", out.runs.length, "Units:", out.units.length);
