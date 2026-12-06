#!/usr/bin/env node
/**
 * Packaging gate. Lists what `vsce` would put in the .vsix and fails when a
 * required file is missing or a forbidden one is present.
 *
 * Run after `npm run compile` (it imports the compiled rules from out/).
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { checkPackageFiles } = require("../out/packagingRules.js");

// --no-install: use the vsce pinned in devDependencies, never a fresh download.
const listing = execFileSync("npx", ["--no-install", "vsce", "ls"], {
  encoding: "utf-8",
  shell: process.platform === "win32",
});
const files = listing.split(/\r?\n/).filter((line) => line.trim() !== "");
const problems = checkPackageFiles(files);

if (problems.length > 0) {
  console.error("Package check FAILED:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`Package check passed (${files.length} files).`);
