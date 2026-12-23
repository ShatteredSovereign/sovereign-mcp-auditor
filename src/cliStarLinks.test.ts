/**
 * Star/Feedback links on the command line: shown for a person at a terminal,
 * and silent everywhere else (CI, pipes, JSON/SARIF, programmatic callers).
 * Process-level tests run the compiled CLI in out/, as scripts/check-cli.mjs does.
 */
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "./cli";
import { USAGE } from "./cliArgs";
import { ISSUES_URL, processTerminalFacts, REPOSITORY_URL, showStarLinks, STAR_LINKS_FEEDBACK, STAR_LINKS_HELP, type TerminalFacts } from "./cliStarLinks";
import { feedbackUsage, runFeedback } from "./feedbackCli";
import type { FeedbackIo, FeedbackRuntime } from "./feedbackCli";

const person: TerminalFacts = { stdoutIsTty: true, stdinIsTty: true, env: {}, argv: ["--help"] };

describe("showStarLinks", () => {
  it("is true only for a person at a terminal outside CI", () => {
    expect(showStarLinks(person)).toBe(true);
  });

  it.each([
    ["stdout piped", { stdoutIsTty: false }],
    ["stdin not a terminal", { stdinIsTty: false }],
  ])("is false when %s", (_label, change) => {
    expect(showStarLinks({ ...person, ...change })).toBe(false);
  });

  it.each(["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "TF_BUILD"])("is false when %s is set", (name) => {
    expect(showStarLinks({ ...person, env: { [name]: "true" } })).toBe(false);
    expect(showStarLinks({ ...person, env: { [name]: "1" } })).toBe(false);
  });

  it.each(["", "false", "FALSE", "0"])("ignores a CI value of %j", (value) => {
    expect(showStarLinks({ ...person, env: { CI: value } })).toBe(true);
  });

  it.each([["--json"], ["--format", "json"], ["--format=json"], ["--format", "sarif"], ["--format=sarif"], ["scan", "--json"]])(
    "is false for machine-readable output %j",
    (...argv) => {
      expect(showStarLinks({ ...person, argv })).toBe(false);
    },
  );

  it("allows --format text", () => {
    expect(showStarLinks({ ...person, argv: ["--help", "--format", "text"] })).toBe(true);
  });

  it("reads the running process without throwing", () => {
    const facts = processTerminalFacts(["--help"]);
    expect(typeof showStarLinks(facts)).toBe("boolean");
  });

  it("names the repository and the issues page", () => {
    expect(REPOSITORY_URL).toBe("https://github.com/ShatteredSovereign/sovereign-mcp-auditor");
    expect(STAR_LINKS_HELP).toContain(REPOSITORY_URL);
    expect(STAR_LINKS_HELP).toContain(ISSUES_URL);
    expect(STAR_LINKS_FEEDBACK).toContain(REPOSITORY_URL);
  });
});

async function help(argv: string[], facts: TerminalFacts): Promise<{ out: string[]; err: string[]; code: number }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { stdout: (t) => out.push(t), stderr: (t) => err.push(t), cwd: process.cwd(), terminal: () => facts });
  return { out, err, code };
}

describe("main --help", () => {
  it.each([["--help"], ["-h"], ["scan", "--help"]])("adds the links for a person at a terminal (%j)", async (...argv) => {
    const r = await help(argv, person);
    expect(r.code).toBe(0);
    expect(r.out).toEqual([USAGE + STAR_LINKS_HELP]);
    expect(r.err).toEqual([]);
  });

  it.each([
    ["CI", { env: { CI: "true" } }],
    ["piped stdout", { stdoutIsTty: false }],
    ["no terminal on stdin", { stdinIsTty: false }],
    ["--json", { argv: ["--help", "--json"] }],
  ])("prints exactly the old help under %s", async (_label, change) => {
    const argv = "argv" in change ? [...change.argv] : ["--help"];
    const r = await help(argv, { ...person, ...change, argv });
    expect(r.out).toEqual([USAGE]);
  });

  it("never adds links to usage errors, even at a terminal", async () => {
    const err: string[] = [];
    const code = await main(["bogus"], { stdout: () => undefined, stderr: (t) => err.push(t), cwd: process.cwd(), terminal: () => person });
    expect(code).toBe(2);
    expect(err.join("")).not.toContain(REPOSITORY_URL);
  });

  it("never adds links to --version or scan output", async () => {
    const out: string[] = [];
    await main(["--version"], { stdout: (t) => out.push(t), stderr: () => undefined, cwd: process.cwd(), terminal: () => person });
    await main(["scan", "--workspace", path.join(__dirname, "..", "test", "fixtures", "cli-workspace")], {
      stdout: (t) => out.push(t),
      stderr: (t) => out.push(t),
      cwd: process.cwd(),
      terminal: () => person,
    });
    expect(out.join("\n")).not.toContain("Star it on GitHub");
  });
});

function feedbackHarness(starLinks: boolean | undefined, interactive = true) {
  const out: string[] = [];
  const err: string[] = [];
  const io: FeedbackIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive,
    ask: async () => "",
    ...(starLinks === undefined ? {} : { starLinks }),
  };
  const runtime: FeedbackRuntime = {
    pkg: { name: "sovereign-mcp-auditor", version: "0.3.0" },
    readFile: () => "",
    writeFile: () => undefined,
    openUrl: async () => true,
    runGh: async () => ({ code: 0, stdout: "", stderr: "" }),
  };
  return { io, runtime, out, err };
}

describe("feedback command links", () => {
  it("adds the links to feedback --help only when allowed", async () => {
    const on = feedbackHarness(true);
    await runFeedback(["--help"], on.io, on.runtime);
    expect(on.out.join("")).toBe(feedbackUsage("sovereign-mcp-auditor") + STAR_LINKS_HELP + "\n");
    for (const flag of [false, undefined]) {
      const off = feedbackHarness(flag);
      await runFeedback(["--help"], off.io, off.runtime);
      expect(off.out.join("")).toBe(feedbackUsage("sovereign-mcp-auditor"));
    }
  });

  it("adds one star line after an interactive draft only when allowed", async () => {
    const args = ["--bug", "--title", "T", "--message", "M", "--no-open"];
    const on = feedbackHarness(true);
    expect(await runFeedback(args, on.io, on.runtime)).toBe(0);
    expect(on.out.join("").endsWith(STAR_LINKS_FEEDBACK)).toBe(true);

    const off = feedbackHarness(undefined);
    await runFeedback(args, off.io, off.runtime);
    expect(off.out.join("")).not.toContain(REPOSITORY_URL + "\n");
    expect(off.out.join("") + STAR_LINKS_FEEDBACK).toBe(on.out.join(""));
  });

  it("adds nothing to feedback usage errors", async () => {
    const h = feedbackHarness(true, false);
    expect(await runFeedback(["--bogus"], h.io, h.runtime)).toBe(2);
    expect(h.err.join("")).not.toContain("Star it on GitHub");
    const missing = feedbackHarness(true, false);
    expect(await runFeedback([], missing.io, missing.runtime)).toBe(2);
    expect(missing.out.join("") + missing.err.join("")).not.toContain("Star it on GitHub");
  });
});

describe("compiled CLI process output", () => {
  const cli = path.join(__dirname, "..", "out", "cli.js");
  const fixture = path.join(__dirname, "..", "test", "fixtures", "cli-workspace");

  function run(args: string[], env: Record<string, string> = {}): { stdout: string; stderr: string; status: number | null } {
    const clean = { ...process.env };
    for (const name of ["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "TF_BUILD"]) delete clean[name];
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...clean, ...env }, input: "" });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  }

  // spawnSync pipes stdout and stdin, so these are the non-TTY cases.
  it.each([
    [["--help"]],
    [["scan", "--help"]],
    [["feedback", "--help"]],
    [["feedback", "--bug", "--title", "T", "--message", "M", "--no-open"]],
    [["scan", "--workspace", fixture]],
    [["scan", "--workspace", fixture, "--json"]],
    [["scan", "--workspace", fixture, "--format", "sarif"]],
    [["--version"]],
  ])("piped %j prints no Star/Feedback links", (args) => {
    const r = run(args);
    expect(r.stdout + r.stderr).not.toContain("Star it on GitHub");
    expect(r.stdout + r.stderr).not.toContain("a star helps others find it");
  });

  it("piped --help is byte-identical to USAGE", () => {
    expect(run(["--help"]).stdout).toBe(USAGE + "\n");
  });

  it("CI=true piped output prints no links", () => {
    for (const args of [["--help"], ["feedback", "--help"]]) {
      const r = run(args, { CI: "true" });
      expect(r.stdout + r.stderr).not.toContain("Star it on GitHub");
    }
  });
});

describe.skipIf(process.platform === "win32")("compiled CLI in a pseudo-terminal (Linux and macOS)", () => {
  const cli = path.join(__dirname, "..", "out", "cli.js");

  function tty(args: string[], env: Record<string, string> = {}): string {
    const clean: Record<string, string | undefined> = { ...process.env };
    for (const name of ["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "TF_BUILD"]) delete clean[name];
    const quote = (s: string): string => "'" + s.replace(/'/g, "'\\''") + "'";
    const command = [process.execPath, cli, ...args].map(quote).join(" ");
    const result = spawnSync("script", ["-qec", command, "/dev/null"], { encoding: "utf8", env: { ...clean, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    return result.stdout.replace(/\r/g, "");
  }

  it("shows the links in --help and feedback --help for a person at a terminal", () => {
    const probe = spawnSync("script", ["--version"], { encoding: "utf8" });
    if (probe.error) return; // No util-linux/BSD script here; the unit tests still cover the decision.
    expect(tty(["--help"])).toContain("Star it on GitHub: " + REPOSITORY_URL);
    expect(tty(["feedback", "--help"])).toContain("Star it on GitHub: " + REPOSITORY_URL);
  });

  it("shows the star line after an interactive feedback draft", () => {
    const probe = spawnSync("script", ["--version"], { encoding: "utf8" });
    if (probe.error) return;
    expect(tty(["feedback", "--bug", "--title", "T", "--message", "M", "--no-open"])).toContain("a star helps others find it: " + REPOSITORY_URL);
  });

  it("stays silent in a terminal when CI=true or JSON is requested", () => {
    const probe = spawnSync("script", ["--version"], { encoding: "utf8" });
    if (probe.error) return;
    expect(tty(["--help"], { CI: "true" })).not.toContain("Star it on GitHub");
    expect(tty(["feedback", "--help"], { GITHUB_ACTIONS: "true" })).not.toContain("Star it on GitHub");
    expect(tty(["--help", "--json"])).not.toContain("Star it on GitHub");
  });
});
