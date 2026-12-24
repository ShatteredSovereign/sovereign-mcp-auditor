/**
 * @file starPrompt.ts
 * @description One-time milestone prompt asking whether the user wants to rate
 * the extension, star the repository or send feedback, plus the
 * "Star on GitHub" and "Rate on Marketplace" commands.
 *
 * An "audit" here is one monitoring session that started with at least one MCP
 * server (MonitorController calls {@link StarPrompt.recordAudit} for each).
 * After the third, a non-blocking notification offers "Rate Extension",
 * "Star on GitHub", "Send Feedback" and "Don't ask again".
 *
 * Contract:
 * - The notification is shown at most once per installation. The "shown" flag
 *   is written before the notification appears, so any outcome (a button, the
 *   close button, a window reload while it is open, a crash) leaves it set.
 * - Calls to recordAudit are serialized, so two audits that finish together
 *   cannot both read the old count or both show the notification.
 * - Nothing here touches the network. "Star on GitHub" only opens the
 *   repository page in the user's browser; GitHub asks them to sign in and
 *   star it there. "Rate Extension" only opens the review page of the
 *   Marketplace or Open VSX (see marketplaceReview.ts); rating happens there.
 * - Storage failures never throw into monitoring: the prompt is skipped.
 */

/** Public GitHub repository URL for Sovereign MCP Auditor. */
export const REPOSITORY_URL = "https://github.com/ShatteredSovereign/sovereign-mcp-auditor";

/** Completed audits needed before the prompt may appear. */
export const STAR_PROMPT_AFTER_AUDITS = 3;

/** globalState key: how many audits have completed, capped at {@link STAR_PROMPT_AFTER_AUDITS}. */
export const AUDIT_COUNT_KEY = "sovereign-mcp-auditor.starPrompt.completedAudits";
/** globalState key: true once the prompt has been shown (or can no longer be shown safely). */
export const PROMPT_SHOWN_KEY = "sovereign-mcp-auditor.starPrompt.shown";


export const RATE_ACTION = "Rate Extension";
export const STAR_ACTION = "Star on GitHub";
export const FEEDBACK_ACTION = "Send Feedback";
export const NEVER_ACTION = "Don't ask again";

export const PROMPT_MESSAGE =
  "Thanks for using Sovereign MCP Auditor. If it is useful, would you rate it, star it on GitHub or send feedback? This is the only time this message appears.";

/** The part of `vscode.Memento` used here. */
export interface PromptStorage {
  get(key: string): unknown;
  update(key: string, value: unknown): Thenable<void>;
}

/** The editor calls used here, replaceable in tests. */
export interface StarPromptUi {
  /** Show a non-blocking notification; resolves with the chosen label, or undefined when dismissed. */
  showInformationMessage(message: string, ...actions: string[]): Thenable<string | undefined>;
  openExternal(url: string): Thenable<boolean>;
  /** The review page for this editor (Marketplace or Open VSX). */
  reviewUrl(): string;
  /** Run the existing "Report a Bug or Request a Feature" flow. */
  sendFeedback(): Thenable<unknown>;
  /** Report a failure that should not interrupt the user. */
  logFailure(error: unknown): void;
}

/** A stored count, treating anything that is not a non-negative integer as zero. */
function storedCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** Coordinates the one-time milestone prompt after three completed audits. */
export class StarPrompt {
  /** Tail of the queue that serializes recordAudit calls. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: PromptStorage,
    private readonly ui: StarPromptUi,
  ) {}

  /**
   * Count one completed audit and show the prompt if this was the
   * {@link STAR_PROMPT_AFTER_AUDITS}th and it has never been shown.
   * Never rejects.
   */
  recordAudit(): Promise<void> {
    const run = this.queue.then(() => this.countAndMaybePrompt());
    // Keep the queue alive after a failure; countAndMaybePrompt handles its own errors.
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Open the repository page in the browser (the "Star on GitHub" command and button). */
  openRepository(): Promise<void> {
    return this.openPage(() => REPOSITORY_URL);
  }

  /** Open this editor's review page in the browser (the "Rate on Marketplace" command and button). */
  openReview(): Promise<void> {
    return this.openPage(() => this.ui.reviewUrl());
  }

  /** Open a page in the browser; a missing browser or a failing URL lookup is logged, never thrown. */
  private async openPage(url: () => string): Promise<void> {
    try {
      const target = url();
      if (!(await this.ui.openExternal(target))) {
        this.ui.logFailure(new Error(`could not open ${target}`));
      }
    } catch (error) {
      this.ui.logFailure(error);
    }
  }

  private async countAndMaybePrompt(): Promise<void> {
    try {
      if (this.storage.get(PROMPT_SHOWN_KEY) === true) return;
      const count = Math.min(storedCount(this.storage.get(AUDIT_COUNT_KEY)) + 1, STAR_PROMPT_AFTER_AUDITS);
      await this.storage.update(AUDIT_COUNT_KEY, count);
      if (count < STAR_PROMPT_AFTER_AUDITS) return;
      // Mark before showing: a reload or crash while the notification is open must not bring it back.
      await this.storage.update(PROMPT_SHOWN_KEY, true);
    } catch (error) {
      this.ui.logFailure(error);
      return;
    }
    await this.ask();
  }

  private async ask(): Promise<void> {
    let choice: string | undefined;
    try {
      choice = await this.ui.showInformationMessage(PROMPT_MESSAGE, RATE_ACTION, STAR_ACTION, FEEDBACK_ACTION, NEVER_ACTION);
    } catch (error) {
      this.ui.logFailure(error);
      return;
    }
    try {
      if (choice === RATE_ACTION) await this.openReview();
      else if (choice === STAR_ACTION) await this.openRepository();
      else if (choice === FEEDBACK_ACTION) await this.ui.sendFeedback();
      // NEVER_ACTION, the close button and unknown labels: already marked shown, nothing else to do.
    } catch (error) {
      this.ui.logFailure(error);
    }
  }
}
