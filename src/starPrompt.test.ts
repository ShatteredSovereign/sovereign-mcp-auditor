import { describe, expect, it } from "vitest";
import {
  AUDIT_COUNT_KEY,
  FEEDBACK_ACTION,
  NEVER_ACTION,
  PROMPT_MESSAGE,
  PROMPT_SHOWN_KEY,
  RATE_ACTION,
  REPOSITORY_URL,
  STAR_ACTION,
  StarPrompt,
  type PromptStorage,
  type StarPromptUi,
} from "./starPrompt";
import { MARKETPLACE_REVIEW_URL, OPEN_VSX_REVIEW_URL } from "./marketplaceReview";

/** In-memory Memento; `delay` makes each write yield so interleavings are exercised. */
class MemoryStorage implements PromptStorage {
  readonly data = new Map<string, unknown>();
  writes = 0;
  failWrites = false;
  constructor(private readonly delay = false) {}
  get(key: string): unknown {
    return this.data.get(key);
  }
  async update(key: string, value: unknown): Promise<void> {
    if (this.delay) await new Promise<void>((r) => setImmediate(r));
    if (this.failWrites) throw new Error("storage unavailable");
    this.writes += 1;
    this.data.set(key, value);
  }
}

interface Harness {
  readonly storage: MemoryStorage;
  readonly prompt: StarPrompt;
  readonly shown: string[][];
  readonly opened: string[];
  feedbackRuns: number;
  readonly failures: unknown[];
  answer: string | undefined;
  openResult: boolean;
  throwOnShow: boolean;
}

function harness(options: { delay?: boolean; answer?: string | undefined } = {}): Harness {
  const storage = new MemoryStorage(options.delay ?? false);
  const h: Harness = {
    storage,
    prompt: undefined as unknown as StarPrompt,
    shown: [],
    opened: [],
    feedbackRuns: 0,
    failures: [],
    answer: options.answer,
    openResult: true,
    throwOnShow: false,
  };
  const ui: StarPromptUi = {
    showInformationMessage: async (message, ...actions) => {
      h.shown.push([message, ...actions]);
      if (h.throwOnShow) throw new Error("no window");
      await new Promise<void>((r) => setImmediate(r));
      return h.answer;
    },
    openExternal: async (url) => {
      h.opened.push(url);
      return h.openResult;
    },
    reviewUrl: () => MARKETPLACE_REVIEW_URL,
    sendFeedback: async () => {
      h.feedbackRuns += 1;
    },
    logFailure: (error) => h.failures.push(error),
  };
  (h as { prompt: StarPrompt }).prompt = new StarPrompt(storage, ui);
  return h;
}

describe("StarPrompt milestone counter", () => {
  it("does not prompt after the first or second completed audit", async () => {
    const h = harness();
    await h.prompt.recordAudit();
    await h.prompt.recordAudit();
    expect(h.shown).toEqual([]);
    expect(h.storage.get(AUDIT_COUNT_KEY)).toBe(2);
    expect(h.storage.get(PROMPT_SHOWN_KEY)).toBeUndefined();
  });

  it("prompts once after the third completed audit, with the four actions", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
    expect(h.shown).toEqual([[PROMPT_MESSAGE, RATE_ACTION, STAR_ACTION, FEEDBACK_ACTION, NEVER_ACTION]]);
    expect(h.storage.get(PROMPT_SHOWN_KEY)).toBe(true);
  });

  it("never prompts again on the fourth and later audits", async () => {
    const h = harness();
    for (let i = 0; i < 50; i++) await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
    // The count stops at the milestone instead of growing forever.
    expect(h.storage.get(AUDIT_COUNT_KEY)).toBe(3);
  });

  it("does not prompt a new window or session once shown, even with a fresh prompt object", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
    const again = harness();
    for (const [k, v] of h.storage.data) again.storage.data.set(k, v);
    for (let i = 0; i < 5; i++) await again.prompt.recordAudit();
    expect(again.shown).toEqual([]);
  });

  it.each([
    ["a string", "3"],
    ["a negative number", -4],
    ["a fraction", 2.5],
    ["NaN", Number.NaN],
    ["an object", { count: 3 }],
    ["null", null],
  ])("treats a corrupt stored count (%s) as zero", async (_label, corrupt) => {
    const h = harness();
    h.storage.data.set(AUDIT_COUNT_KEY, corrupt);
    await h.prompt.recordAudit();
    expect(h.storage.get(AUDIT_COUNT_KEY)).toBe(1);
    expect(h.shown).toEqual([]);
  });

  it("treats a non-true shown flag as not shown", async () => {
    const h = harness();
    h.storage.data.set(PROMPT_SHOWN_KEY, "yes");
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
  });
});

describe("StarPrompt outcomes", () => {
  async function thirdAudit(h: Harness): Promise<void> {
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
  }

  it("Star on GitHub opens the repository in the browser", async () => {
    const h = harness({ answer: STAR_ACTION });
    await thirdAudit(h);
    expect(h.opened).toEqual([REPOSITORY_URL]);
    expect(h.feedbackRuns).toBe(0);
  });

  it("Send Feedback runs the existing report flow and opens nothing itself", async () => {
    const h = harness({ answer: FEEDBACK_ACTION });
    await thirdAudit(h);
    expect(h.feedbackRuns).toBe(1);
    expect(h.opened).toEqual([]);
  });

  it.each([
    ["Don't ask again", NEVER_ACTION],
    ["dismissed", undefined],
    ["an unknown label", "Something else"],
  ])("%s does nothing and never prompts again", async (_label, answer) => {
    const h = harness({ answer });
    await thirdAudit(h);
    for (let i = 0; i < 5; i++) await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
    expect(h.opened).toEqual([]);
    expect(h.feedbackRuns).toBe(0);
  });

  it("logs, without throwing, when the browser cannot be opened", async () => {
    const h = harness({ answer: STAR_ACTION });
    h.openResult = false;
    await thirdAudit(h);
    expect(h.failures).toHaveLength(1);
  });

  it("stays marked shown when the notification itself fails", async () => {
    const h = harness();
    h.throwOnShow = true;
    await thirdAudit(h);
    h.throwOnShow = false;
    await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
    expect(h.failures).toHaveLength(1);
  });

  it("skips the prompt, without throwing, when storage cannot be written", async () => {
    const h = harness();
    h.storage.failWrites = true;
    for (let i = 0; i < 4; i++) await expect(h.prompt.recordAudit()).resolves.toBeUndefined();
    expect(h.shown).toEqual([]);
    expect(h.failures.length).toBeGreaterThan(0);
  });
});

describe("StarPrompt concurrency", () => {
  it("counts audits that finish together and prompts exactly once", async () => {
    const h = harness({ delay: true });
    await Promise.all(Array.from({ length: 10 }, () => h.prompt.recordAudit()));
    expect(h.shown).toHaveLength(1);
    expect(h.storage.get(AUDIT_COUNT_KEY)).toBe(3);
  });

  it("does not lose counts when the first audits finish together", async () => {
    const h = harness({ delay: true });
    await Promise.all([h.prompt.recordAudit(), h.prompt.recordAudit()]);
    expect(h.shown).toEqual([]);
    await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
  });

  it("keeps counting after a failed call", async () => {
    const h = harness();
    h.storage.failWrites = true;
    await h.prompt.recordAudit();
    h.storage.failWrites = false;
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
  });

  it("stress: 1,000 concurrent completions prompt once", async () => {
    const h = harness();
    const started = Date.now();
    await Promise.all(Array.from({ length: 1000 }, () => h.prompt.recordAudit()));
    expect(h.shown).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("StarPrompt failures in actions", () => {
  it("logs when opening the browser throws after Star on GitHub", async () => {
    const h = harness({ answer: STAR_ACTION });
    const ui = h.prompt as unknown as { ui: { openExternal: (u: string) => Promise<boolean> } };
    ui.ui.openExternal = () => Promise.reject(new Error("no browser"));
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
    expect(h.failures).toHaveLength(1);
    await expect(h.prompt.openRepository()).resolves.toBeUndefined();
    expect(h.failures).toHaveLength(2);
  });

  it("logs when the feedback flow throws after Send Feedback", async () => {
    const h = harness({ answer: FEEDBACK_ACTION });
    const ui = h.prompt as unknown as { ui: { sendFeedback: () => Promise<unknown> } };
    ui.ui.sendFeedback = () => Promise.reject(new Error("flow failed"));
    for (let i = 0; i < 4; i++) await h.prompt.recordAudit();
    expect(h.failures).toHaveLength(1);
    expect(h.shown).toHaveLength(1);
  });
});

describe("StarPrompt rating", () => {
  it("Rate Extension opens this editor's review page and nothing else", async () => {
    const h = harness({ answer: RATE_ACTION });
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
    expect(h.opened).toEqual([MARKETPLACE_REVIEW_URL]);
    expect(h.feedbackRuns).toBe(0);
  });

  it("Rate Extension opens the Open VSX review page when the editor uses Open VSX", async () => {
    const h = harness({ answer: RATE_ACTION });
    (h.prompt as unknown as { ui: { reviewUrl: () => string } }).ui.reviewUrl = () => OPEN_VSX_REVIEW_URL;
    for (let i = 0; i < 3; i++) await h.prompt.recordAudit();
    expect(h.opened).toEqual([OPEN_VSX_REVIEW_URL]);
  });

  it("choosing Rate Extension leaves the prompt marked shown", async () => {
    const h = harness({ answer: RATE_ACTION });
    for (let i = 0; i < 8; i++) await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
    expect(h.storage.get(PROMPT_SHOWN_KEY)).toBe(true);
  });

  it("openReview opens the review page without touching storage", async () => {
    const h = harness();
    await h.prompt.openReview();
    expect(h.opened).toEqual([MARKETPLACE_REVIEW_URL]);
    expect(h.storage.writes).toBe(0);
  });

  it("logs, without throwing, when the review page cannot be opened", async () => {
    const h = harness();
    h.openResult = false;
    await expect(h.prompt.openReview()).resolves.toBeUndefined();
    expect(h.failures).toHaveLength(1);
  });

  it("logs, without throwing, when the review URL lookup throws", async () => {
    const h = harness();
    (h.prompt as unknown as { ui: { reviewUrl: () => string } }).ui.reviewUrl = () => {
      throw new Error("no editor info");
    };
    await expect(h.prompt.openReview()).resolves.toBeUndefined();
    expect(h.opened).toEqual([]);
    expect(h.failures).toHaveLength(1);
  });

  it("keeps the same storage keys as before, so users who already saw the prompt never see it again", async () => {
    expect(AUDIT_COUNT_KEY).toBe("sovereign-mcp-auditor.starPrompt.completedAudits");
    expect(PROMPT_SHOWN_KEY).toBe("sovereign-mcp-auditor.starPrompt.shown");
    const h = harness();
    // State written by the earlier release, after the user dismissed the three-button prompt.
    h.storage.data.set(AUDIT_COUNT_KEY, 3);
    h.storage.data.set(PROMPT_SHOWN_KEY, true);
    for (let i = 0; i < 10; i++) await h.prompt.recordAudit();
    expect(h.shown).toEqual([]);
  });

  it("does not re-prompt a user from the earlier release who is partway to the milestone", async () => {
    const h = harness();
    h.storage.data.set(AUDIT_COUNT_KEY, 2);
    await h.prompt.recordAudit();
    expect(h.shown).toEqual([[PROMPT_MESSAGE, RATE_ACTION, STAR_ACTION, FEEDBACK_ACTION, NEVER_ACTION]]);
    await h.prompt.recordAudit();
    expect(h.shown).toHaveLength(1);
  });
});

describe("StarPrompt command", () => {
  it("openRepository opens the repository URL", async () => {
    const h = harness();
    await h.prompt.openRepository();
    expect(h.opened).toEqual([REPOSITORY_URL]);
    expect(h.storage.writes).toBe(0);
  });
});
