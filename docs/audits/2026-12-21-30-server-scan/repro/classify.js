#!/usr/bin/env node
const fs = require("fs");
const path = require("path");

const WORKDIR = process.env.WORKDIR || path.resolve(__dirname, "work");
const REPOS_DIR = process.env.REPOS_DIR || path.join(WORKDIR, "repos");

const d = JSON.parse(fs.readFileSync(path.join(WORKDIR, "raw-cli.json"), "utf8"));
const isTest = (f) =>
  /(^|\/)(tests?|__tests__|e2e|spec|specs|mocks?|fixtures?|examples?|evals?|docs|scripts|benchmarks?|testing|test-utils|test-helpers|test-support|accuracy-tests|integration-tests|eval-tests|harness-tester|browser-tests|e2e-tests)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.go$|(^|\/)test_[^/]*\.py$|(^|\/)conftest\.py$|\.e2e\.[a-z]+$/i.test(
    f || ""
  );

for (const u of d.units) {
  const root = path.join(REPOS_DIR, u.dir) + path.sep;
  for (const f of u.findings) {
    f.relFile = (f.file || "").replace(root, "").replace(/\\/g, "/");
    f.scope = isTest(f.relFile) ? "test-or-tooling" : "production";
  }
}

fs.writeFileSync(path.join(WORKDIR, "classified.json"), JSON.stringify(d));
console.log("Classified", d.units.length, "units");
