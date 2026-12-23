import { beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { fake } from "./testVscode";
import { registerStarPrompt, STAR_COMMAND } from "./starPromptVscode";
import { AUDIT_COUNT_KEY, PROMPT_SHOWN_KEY, REPOSITORY_URL, STAR_ACTION } from "./starPrompt";

function context(): { subscriptions: Array<{ dispose(): void }>; globalState: { get(key: string): unknown; update(key: string, value: unknown): Promise<void> } } {
  const data = new Map<string, unknown>();
  return {
    subscriptions: [],
    globalState: {
      get: (key) => data.get(key),
      update: async (key, value) => void data.set(key, value),
    },
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe("registerStarPrompt (VS Code wiring)", () => {
  beforeEach(() => fake.reset());

  it("registers Star on GitHub, which opens the repository and nothing else", async () => {
    const ctx = context();
    registerStarPrompt(ctx as never);
    expect(ctx.subscriptions).toHaveLength(1);
    const command = fake.registered.get(STAR_COMMAND);
    expect(command).toBeDefined();
    await command?.();
    expect(fake.opened).toEqual([REPOSITORY_URL]);
    expect(fake.messages).toEqual([]);
  });

  it("declares the command in package.json with the expected title", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")) as {
      version: string; contributes: { commands: Array<{ command: string; title: string }> };
    };
    expect(manifest.contributes.commands).toContainEqual({ command: STAR_COMMAND, title: "Sovereign MCP Auditor: Star on GitHub" });
    expect(manifest).not.toHaveProperty("scripts.postinstall");
  });

  it("counts completed audits and shows the prompt after the third", async () => {
    const ctx = context();
    const completed = registerStarPrompt(ctx as never);
    completed();
    completed();
    await tick();
    expect(fake.messages).toEqual([]);
    completed();
    await tick();
    expect(fake.messages).toHaveLength(1);
    expect(fake.messages[0]?.items).toEqual(["Star on GitHub", "Send Feedback", "Don't ask again"]);
    expect(ctx.globalState.get(PROMPT_SHOWN_KEY)).toBe(true);
    expect(ctx.globalState.get(AUDIT_COUNT_KEY)).toBe(3);
    completed();
    await tick();
    expect(fake.messages).toHaveLength(1);
  });

  it("Send Feedback runs the existing Report a Bug or Request a Feature command", async () => {
    const ctx = context();
    const completed = registerStarPrompt(ctx as never);
    fake.answers.push("Send Feedback");
    for (let i = 0; i < 3; i++) completed();
    await tick();
    expect(fake.executed.map((e) => e.command)).toEqual(["sovereign-mcp-auditor.reportIssue"]);
  });

  it("Star on GitHub from the prompt opens the repository", async () => {
    const ctx = context();
    const completed = registerStarPrompt(ctx as never);
    fake.answers.push(STAR_ACTION);
    for (let i = 0; i < 3; i++) completed();
    await tick();
    expect(fake.opened).toEqual([REPOSITORY_URL]);
  });
});
