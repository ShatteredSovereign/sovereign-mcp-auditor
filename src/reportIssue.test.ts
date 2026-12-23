import { describe, expect, it } from "vitest";
import { COPY_ACTION, OPEN_ACTION, reportIssue } from "./reportIssue";
import type { ReportIssueUi } from "./reportIssue";
import type { FeedbackKind } from "./feedback";

const context = {
  packageName: "sovereign-mcp-auditor",
  packageVersion: "0.1.6",
  nodeVersion: "v22.12.0",
  platform: "linux",
  arch: "x64",
  osRelease: "6.8.0",
  editor: "Code 1.99.0",
  env: {},
  homeDir: "/home/fakeuser",
};

function fakeUi(options: { kind?: FeedbackKind; answers?: (string | undefined)[]; choice?: string; opens?: boolean }): {
  ui: ReportIssueUi;
  drafts: string[];
  opened: string[];
  copied: string[];
  notes: string[];
  asked: string[];
} {
  const answers = [...(options.answers ?? [])];
  const drafts: string[] = [];
  const opened: string[] = [];
  const copied: string[] = [];
  const notes: string[] = [];
  const asked: string[] = [];
  const ui: ReportIssueUi = {
    pickKind: async () => options.kind,
    ask: async (prompt) => {
      asked.push(prompt);
      return answers.shift();
    },
    showDraft: async (markdown) => {
      drafts.push(markdown);
    },
    choose: async () => options.choice,
    openExternal: async (url) => {
      opened.push(url);
      return options.opens ?? true;
    },
    copy: async (text) => {
      copied.push(text);
    },
    notify: (message) => {
      notes.push(message);
    },
  };
  return { ui, drafts, opened, copied, notes, asked };
}

describe("reportIssue", () => {
  it("drafts a bug, shows it, and opens the pre-filled issue only when the user chooses to", async () => {
    const h = fakeUi({ kind: "bug", answers: ["Panel is blank", "It stays empty at /home/someone/x", "Traffic table renders", "open it"], choice: OPEN_ACTION });
    expect(await reportIssue(h.ui, context)).toBe("opened");
    expect(h.drafts).toHaveLength(1);
    expect(h.drafts[0]).toContain("### What happened?\n\nIt stays empty at ~/x");
    expect(h.drafts[0]).toContain("### Editor and version\n\nCode 1.99.0");
    expect(h.opened).toHaveLength(1);
    const url = new URL(h.opened[0] ?? "");
    expect(url.pathname).toBe("/ShatteredSovereign/sovereign-mcp-auditor/issues/new");
    expect(url.searchParams.get("template")).toBe("bug_report.yml");
    expect(url.searchParams.get("title")).toBe("Panel is blank");
    expect(url.searchParams.get("expected")).toBe("Traffic table renders");
    expect(url.searchParams.get("reproduce")).toBe("open it");
    expect(url.searchParams.get("editor")).toBe("Code 1.99.0");
    expect(h.copied).toEqual([]);
  });

  it("drafts a feature request", async () => {
    const h = fakeUi({ kind: "feature", answers: ["Export traffic", "I want to keep a session", "export to JSON"], choice: OPEN_ACTION });
    expect(await reportIssue(h.ui, context)).toBe("opened");
    const url = new URL(h.opened[0] ?? "");
    expect(url.searchParams.get("template")).toBe("feature_request.yml");
    expect(url.searchParams.get("proposal")).toBe("export to JSON");
    expect(h.asked[1]).toBe("What problem are you trying to solve?");
  });

  it("leaves optional feature answers out when they are blank or dismissed", async () => {
    const feature = fakeUi({ kind: "feature", answers: ["T", "D", undefined], choice: OPEN_ACTION });
    await reportIssue(feature.ui, context);
    expect(new URL(feature.opened[0] ?? "").searchParams.has("proposal")).toBe(false);
  });

  it("copies the text instead when asked, and says where to paste it", async () => {
    const h = fakeUi({ kind: "bug", answers: ["T", "D", "E", "S"], choice: COPY_ACTION });
    expect(await reportIssue(h.ui, context)).toBe("copied");
    expect(h.copied[0]).toContain("### What happened?\n\nD");
    expect(h.opened).toEqual([]);
    expect(h.notes[0]).toContain("https://github.com/ShatteredSovereign/sovereign-mcp-auditor/issues/new/choose");
  });

  it("opens and copies nothing when the draft is dismissed", async () => {
    const h = fakeUi({ kind: "bug", answers: ["T", "D", "E", "S"] });
    expect(await reportIssue(h.ui, context)).toBe("cancelled");
    expect(h.opened).toEqual([]);
    expect(h.copied).toEqual([]);
  });

  it("stops quietly when any required step is dismissed or blank", async () => {
    for (const [kind, answers] of [
      [undefined, []],
      ["bug", [undefined]],
      ["bug", ["  "]],
      ["bug", ["T", undefined]],
      ["bug", ["T", "D", ""]],
      ["bug", ["T", "D", "E", ""]],
      ["bug", ["T", "D", "E", undefined]],
      ["feature", ["T", ""]],
    ] as const) {
      const h = fakeUi({ ...(kind === undefined ? {} : { kind }), answers: [...answers], choice: OPEN_ACTION });
      expect(await reportIssue(h.ui, context)).toBe("cancelled");
      expect(h.drafts).toEqual([]);
      expect(h.opened).toEqual([]);
    }
  });

  it("says so when the browser could not be opened", async () => {
    const h = fakeUi({ kind: "bug", answers: ["T", "D", "E", "S"], choice: OPEN_ACTION, opens: false });
    expect(await reportIssue(h.ui, context)).toBe("cancelled");
    expect(h.notes[0]).toContain("Nothing was sent");
  });

  it("removes keys and home paths before showing or opening anything", async () => {
    const key = ["sk", "-", "FAKEFAKEFAKEFAKEFAKE1234"].join("");
    const h = fakeUi({ kind: "bug", answers: ["T " + key, "see /home/fakeuser/.config and " + key, "expected ok", "step 1"], choice: OPEN_ACTION });
    await reportIssue(h.ui, context);
    const everything = JSON.stringify([h.drafts, h.opened]);
    expect(everything).not.toContain(key);
    expect(everything).not.toContain("fakeuser");
  });
});
