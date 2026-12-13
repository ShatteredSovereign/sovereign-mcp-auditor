import { describe, expect, it } from "vitest";
import { main } from "./cli";

describe("cli feedback command", () => {
  it("hands everything after the word feedback to the feedback command and returns its exit code", async () => {
    const seen: (readonly string[])[] = [];
    const out: string[] = [];
    const code = await main(["feedback", "--bug", "--title", "t"], {
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
      cwd: process.cwd(),
      feedback: async (args) => {
        seen.push(args);
        return 2;
      },
    });
    expect(code).toBe(2);
    expect(seen).toEqual([["--bug", "--title", "t"]]);
    expect(out).toEqual([]);
  });

  it("still treats other words as before", async () => {
    const err: string[] = [];
    const code = await main(["feedbackish"], { stdout: () => undefined, stderr: (text) => err.push(text), cwd: process.cwd(), feedback: async () => 0 });
    expect(code).toBe(2);
    expect(err.join("")).toContain("unknown command 'feedbackish'");
  });

  it("mentions the feedback command in the help", async () => {
    const out: string[] = [];
    await main(["--help"], { stdout: (text) => out.push(text), stderr: () => undefined, cwd: process.cwd() });
    expect(out.join("")).toContain("sovereign-mcp-auditor feedback [options]");
  });
});
