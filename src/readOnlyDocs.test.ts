import { beforeEach, describe, expect, it } from "vitest";
import { registerReadOnlyDocs } from "./readOnlyDocs";
import { fake, ws } from "./testVscode";
import type * as vscode from "vscode";

function context(): { context: vscode.ExtensionContext; subscriptions: Array<{ dispose(): void }> } {
  const subscriptions: Array<{ dispose(): void }> = [];
  return { context: { subscriptions } as unknown as vscode.ExtensionContext, subscriptions };
}

const SCHEME = "sovereign-mcp-auditor";
const provide = (uri: string) => ws.providers.get(SCHEME)?.provideTextDocumentContent({ toString: () => uri });

beforeEach(() => {
  ws.reset();
  fake.reset();
});

describe("readOnlyDocs", () => {
  it("registers its content provider and opens the stored text in a read-only tab", async () => {
    const { context: ctx, subscriptions } = context();
    const docs = registerReadOnlyDocs(ctx);
    expect(subscriptions).toHaveLength(1);
    await docs.show("Tool definitions", "server text", "json");
    expect(ws.opened).toHaveLength(1);
    const uri = ws.opened[0]?.uri ?? "";
    expect(uri.startsWith(SCHEME + ":/1/")).toBe(true);
    expect(provide(uri)).toBe("server text");
    expect(ws.languages).toEqual([{ uri, language: "json" }]);
  });

  it("makes a hostile title safe for the tab and gives equal titles different documents", async () => {
    const docs = registerReadOnlyDocs(context().context);
    await docs.show("../../etc/passwd?#\u0007", "a");
    await docs.show("../../etc/passwd?#\u0007", "b");
    const [first, second] = ws.opened.map((o) => o.uri);
    expect(first).not.toBe(second);
    expect(first).not.toMatch(/[?#]/);
    expect(first?.slice(SCHEME.length + 1)).not.toContain("..\\/");
    expect(provide(first ?? "")).toBe("a");
    expect(provide(second ?? "")).toBe("b");
  });

  it("keeps only the most recent documents and shows a note for an expired one", async () => {
    const docs = registerReadOnlyDocs(context().context);
    for (let i = 0; i < 51; i++) await docs.show("doc " + i, "text " + i);
    const oldest = ws.opened[0]?.uri ?? "";
    const newest = ws.opened[50]?.uri ?? "";
    expect(provide(oldest)).toMatch(/expired/);
    expect(provide(newest)).toBe("text 50");
  });

  it("opens a side-by-side diff through vscode.diff", async () => {
    const docs = registerReadOnlyDocs(context().context);
    await docs.diff("Definition changed", "before", "after");
    const call = fake.executed.find((c) => c.command === "vscode.diff");
    expect(call).toBeDefined();
    const [left, right, title] = call?.args as [{ toString(): string }, { toString(): string }, string];
    expect(title).toBe("Definition changed");
    expect(provide(left.toString())).toBe("before");
    expect(provide(right.toString())).toBe("after");
  });
});
