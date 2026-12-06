/**
 * ReDoS budget for every pattern the static analyzer runs on a server's
 * source (a file anyone can write). Each pattern is timed in a worker thread
 * on 50,000-character hostile inputs and must stay under 100 ms on each; a
 * catastrophic one is terminated at the deadline and fails the test instead
 * of hanging the suite. The old SQL rule took 206 s on `SELECT` + 10,000
 * spaces, and the old credential rule was quadratic on `token` repeated.
 */
import { describe, expect, it } from "vitest";
import { COMBINATION_RULES, DANGER_PATTERNS, NODE_CHILD_PROCESS } from "./staticRules";
import { HOSTILE_LENGTH, hostileInputs, timeRegex } from "./testSupport";

const BUDGET_MS = 100;

const patterns: [string, RegExp][] = [["NODE_CHILD_PROCESS", NODE_CHILD_PROCESS]];
for (const [i, rule] of DANGER_PATTERNS.entries()) {
  patterns.push([`${rule.category} #${String(i)}`, rule.pattern]);
  if (rule.requires) patterns.push([`${rule.category} #${String(i)} (requires)`, rule.requires]);
}

describe("static rules: ReDoS budget", () => {
  it("the harness fails a catastrophic pattern instead of hanging", async () => {
    await expect(timeRegex(/^(?:a|a)*$/, [["a x 40 then !", `${"a".repeat(40)}!`]], 1_000)).rejects.toThrow(/did not finish/);
  });

  it("covers every rule", () => {
    expect(patterns.length).toBeGreaterThan(DANGER_PATTERNS.length);
    expect(COMBINATION_RULES.length).toBeGreaterThan(0);
  });

  it.each(patterns)(`%s stays under ${String(BUDGET_MS)} ms on ${String(HOSTILE_LENGTH)}-character hostile input`, async (name, pattern) => {
    const { worstLabel, worstMs } = await timeRegex(pattern, hostileInputs(pattern));
    if (process.env.REDOS_REPORT) console.log(`${name}: worst ${worstMs.toFixed(1)} ms (${worstLabel})`);
    expect(worstMs, `slowest input: ${worstLabel}`).toBeLessThan(BUDGET_MS);
  });
});
