/**
 * Time budget for every entry point that runs regular expressions over text a
 * server, a config file or a web page controls: argument and HTML scans, tool
 * definition lint, hidden-text checks, comment stripping, the config readers
 * and the Windows argument quoting. Each runs in a worker thread (compiled
 * out/ modules; `npm test` compiles first) on 50,000-character hostile inputs,
 * so a catastrophic regex fails the test at the deadline instead of hanging it.
 *
 * The budget covers a whole call, which may make several passes, so it is
 * looser than the 100 ms per pattern in staticRules.redos.test.ts. A quadratic
 * pattern still takes seconds here: the old Windows quoting took 1.6 s on
 * 50,000 backslashes.
 */
import * as path from "path";
import { describe, expect, it } from "vitest";
import { HOSTILE_LENGTH, hostileInputs, timeInWorker } from "./testSupport";

const BUDGET_MS = 250;
const OUT = path.join(__dirname, "..", "out");
const load = (module: string): string => `const m = require(${JSON.stringify(path.join(OUT, module))});`;

// Words the entry points' patterns look for, so the hostile inputs hit their slow paths.
const WORDS = /mcpServers bearer token password secret sk ghp_ AKIA eyJ http https javascript script style iframe img url import fetch eval postMessage location important system instructions always before BEGIN PRIVATE KEY Cyrillic/;

const entryPoints: [string, string][] = [
  ["scanArguments", `${load("argumentScan.js")} return (t) => { m.scanArguments([t, "--token=" + t, "https://u:" + t + "@h"]); m.scanArguments({ [t.slice(0, 256)]: t }); };`],
  ["scanHtml", `${load("htmlScan.js")} return (t) => { m.scanHtml(t); m.scanHtml("<script>" + t + "</script>"); m.scanHtml("<a href='" + t + "'>"); m.scanHtml("<style>" + t + "</style>"); };`],
  ["lintListings", `${load("definitionLint.js")} return (t) => m.lintListings([{ server: "s", tools: [{ name: t.slice(0, 256), description: t, inputSchema: { type: "object", properties: { [t.slice(0, 64)]: { type: "string", description: t } } } }] }]);`],
  ["findHidden / reveal / normalizeForMatching", `${load("hiddenText.js")} return (t) => { m.findHidden(t); m.reveal(t); m.normalizeForMatching(t); };`],
  ["stripComments (every language)", `${load("sourceStripper.js")} return (t) => { for (const l of ["js", "python", "go", "rust"]) m.stripComments(t, l); };`],
  ["scanSource (every language)", `${load("staticAnalyzer.js")} return (t) => { for (const l of ["js", "python", "go", "rust"]) m.scanSource(t, l); };`],
  ["parseJson5", `${load("json5.js")} return (t) => m.parseJson5(t);`],
  ["parseJsonc", `${load("jsonc.js")} return (t) => m.parseJsonc(t);`],
  ["parseYamlSubset", `${load("yamlSubset.js")} return (t) => { m.parseYamlSubset(t); m.parseYamlSubset("a:\\n  b: " + t); };`],
  ["escapeWindowsArgument", `const m = require(${JSON.stringify(path.join(__dirname, "proxySpawn.js"))}); return (t) => m.escapeWindowsArgument(t, true);`],
];

describe("untrusted-input entry points: ReDoS budget", () => {
  it.each(entryPoints)(`%s stays under ${String(BUDGET_MS)} ms on ${String(HOSTILE_LENGTH)}-character hostile input`, async (name, setup) => {
    // 60 s is only the worker hang detector. The 250 ms budget below is unchanged.
    const { worstLabel, worstMs } = await timeInWorker(setup, hostileInputs(WORDS), name, 60_000);
    if (process.env.REDOS_REPORT) console.log(`${name}: worst ${worstMs.toFixed(1)} ms (${worstLabel})`);
    expect(worstMs, `slowest input: ${worstLabel}`).toBeLessThan(BUDGET_MS);
  }, 70_000);
});
