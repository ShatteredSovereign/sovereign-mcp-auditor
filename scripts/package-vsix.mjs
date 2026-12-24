#!/usr/bin/env node
/**
 * Builds the VS Code extension .vsix in an isolated staging directory.
 *
 * package.json defines a "files" allowlist for npm pack, while the VSIX uses
 * .vscodeignore (which includes media/ and src/*.js). Because vsce refuses to
 * run when both .vscodeignore and package.json#files exist, this script stages
 * the repo's compiled output into a temporary directory with "files" stripped
 * from the staged package.json copy and invokes vsce package there.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf-8"));

function parseOutPath(argv) {
  for (let i = 0; i < argv.length; i++) {
    if ((argv[i] === "--out" || argv[i] === "-o") && argv[i + 1]) {
      return resolve(argv[i + 1]);
    }
  }
  return join(repoRoot, `${pkg.name}-${pkg.version}.vsix`);
}

function stageExtension(stageDir) {
  const stagedPkg = { ...pkg };
  delete stagedPkg.files;
  delete stagedPkg.scripts?.["vscode:prepublish"];
  writeFileSync(join(stageDir, "package.json"), JSON.stringify(stagedPkg, null, 2) + "\n");

  for (const entry of [".vscodeignore", "README.md", "LICENSE", "out", "media", "src"]) {
    const src = join(repoRoot, entry);
    if (existsSync(src)) {
      cpSync(src, join(stageDir, entry), { recursive: true });
    }
  }
}

const outPath = parseOutPath(process.argv.slice(2));
const vsceBin = join(repoRoot, "node_modules", ".bin", process.platform === "win32" ? "vsce.cmd" : "vsce");

execFileSync("npm", ["run", "compile"], {
  cwd: repoRoot,
  stdio: "inherit",
  shell: process.platform === "win32",
});

const stageDir = mkdtempSync(join(tmpdir(), "auditor-vsix-stage-"));
try {
  stageExtension(stageDir);
  execFileSync(vsceBin, ["package", "--no-dependencies", "--out", outPath], {
    cwd: stageDir,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
} finally {
  rmSync(stageDir, { recursive: true, force: true });
}
