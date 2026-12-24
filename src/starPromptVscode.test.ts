import { beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { fake } from "./testVscode";
import { RATE_COMMAND, registerStarPrompt, STAR_COMMAND } from "./starPromptVscode";
import { AUDIT_COUNT_KEY, PROMPT_SHOWN_KEY, RATE_ACTION, REPOSITORY_URL, STAR_ACTION } from "./starPrompt";
import { MARKETPLACE_REVIEW_URL, OPEN_VSX_REVIEW_URL } from "./marketplaceReview";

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

const tick = (): Promise<void> => new Promise<void>((r) => setImmediate(r));

describe("registerStarPrompt (VS Code wiring)", () => {
  beforeEach(() => fake.reset());

  it("registers Star on GitHub, which opens the repository and nothing else", async () => {
    const ctx = context();
    registerStarPrompt(ctx as never);
    expect(ctx.subscriptions).toHaveLength(2);
    const command = fake.registered.get(STAR_COMMAND);
    expect(command).toBeDefined();
    await command?.();
    expect(fake.opened).toEqual([REPOSITORY_URL]);
    expect(fake.messages).toEqual([]);
  });

  it("registers Rate on Marketplace, which opens the review page and shows nothing", async () => {
    const ctx = context();
    registerStarPrompt(ctx as never);
    const command = fake.registered.get(RATE_COMMAND);
    expect(command).toBeDefined();
    await command?.();
    expect(fake.opened).toEqual([MARKETPLACE_REVIEW_URL]);
    expect(fake.messages).toEqual([]);
    expect(ctx.globalState.get(PROMPT_SHOWN_KEY)).toBeUndefined();
  });

  it.each([
    ["Cursor", "cursor", "Cursor", OPEN_VSX_REVIEW_URL],
    ["VSCodium", "vscodium", "VSCodium", OPEN_VSX_REVIEW_URL],
    ["Windsurf", "windsurf", "Windsurf", OPEN_VSX_REVIEW_URL],
    ["VS Code", "vscode", "Visual Studio Code", MARKETPLACE_REVIEW_URL],
    ["VS Code Insiders", "vscode-insiders", "Visual Studio Code - Insiders", MARKETPLACE_REVIEW_URL],
  ])("Rate on Marketplace in %s opens the right review page", async (_label, scheme, appName, url) => {
    fake.uriScheme = scheme;
    fake.appName = appName;
    registerStarPrompt(context() as never);
    await fake.registered.get(RATE_COMMAND)?.();
    expect(fake.opened).toEqual([url]);
  });

  it("Rate Extension from the prompt in an Open VSX editor opens the Open VSX review page", async () => {
    fake.uriScheme = "cursor";
    fake.appName = "Cursor";
    const completed = registerStarPrompt(context() as never);
    fake.answers.push(RATE_ACTION);
    for (let i = 0; i < 3; i++) completed();
    await tick();
    expect(fake.opened).toEqual([OPEN_VSX_REVIEW_URL]);
  });

  it("declares the rating command in package.json with the expected title", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")) as {
      contributes: { commands: Array<{ command: string; title: string }> };
    };
    expect(manifest.contributes.commands).toContainEqual({
      command: RATE_COMMAND,
      title: "Sovereign MCP Auditor: Rate on Marketplace",
    });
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
    expect(fake.messages[0]?.items).toEqual(["Rate Extension", "Star on GitHub", "Send Feedback", "Don't ask again"]);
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
