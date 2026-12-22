#!/usr/bin/env node
/**
 * Checks what the composite action (action.yml) did, in CI after `uses: ./`.
 * The workflow passes the step's outcome and outputs as environment variables:
 *
 *   EXPECT=findings  the fixture has a critical finding: the step must fail, with
 *                    exit-code 1 and a valid SARIF file (the file is written even
 *                    when the job fails, so it can be uploaded);
 *   EXPECT=pass      with fail-on none the step must pass with exit-code 0 and the
 *                    same kind of file.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const { EXPECT, OUTCOME, EXIT_CODE, SARIF_FILE, WORKSPACE } = process.env;
const failures = [];
const expect = (ok, message) => ok || failures.push(message);

const wantOutcome = EXPECT === "findings" ? "failure" : "success";
const wantExit = EXPECT === "findings" ? "1" : "0";
expect(OUTCOME === wantOutcome, `step outcome '${OUTCOME}', expected '${wantOutcome}'`);
expect(EXIT_CODE === wantExit, `exit-code output '${EXIT_CODE}', expected '${wantExit}'`);
expect(Boolean(SARIF_FILE), "sarif-file output is empty");

const file = SARIF_FILE ? join(WORKSPACE ?? ".", SARIF_FILE) : "";
if (file && !existsSync(file)) failures.push(`SARIF file ${file} was not written`);
else if (file) {
  const log = JSON.parse(readFileSync(file, "utf-8"));
  const uris = log.runs[0].results.map((r) => r.locations[0].physicalLocation?.artifactLocation.uri);
  expect(log.version === "2.1.0", "SARIF version is not 2.1.0");
  expect(uris.length > 0, "SARIF has no results");
  // The fixture is scanned as a sub-folder of the workspace, so paths are repo-relative, not scan-relative.
  expect(uris.every((u) => u === "test/fixtures/cli-workspace/runs-commands.js"), `unexpected locations: ${[...new Set(uris)].join(", ")}`);
}

if (failures.length > 0) {
  console.error("Action check FAILED:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`Action check passed (${EXPECT}).`);
