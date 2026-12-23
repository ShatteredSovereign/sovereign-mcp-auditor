/**
 * The Report a Bug or Request a Feature command, with every editor call behind
 * an interface so the flow can be tested without VS Code. It drafts a redacted
 * report, shows it, and only opens the pre-filled GitHub issue (or copies the
 * text) when the user says so. Nothing is sent by the extension.
 */

import { buildFeedbackReport, feedbackUrl } from "./feedback";
import type { FeedbackContext, FeedbackInput, FeedbackKind } from "./feedback";

/** What the command needs from the editor. */
export interface ReportIssueUi {
  /** Ask whether this is a bug or a feature request; undefined if dismissed. */
  readonly pickKind: () => Promise<FeedbackKind | undefined>;
  /** Ask for one line of text; undefined if dismissed, an empty string if left blank. */
  readonly ask: (prompt: string) => Promise<string | undefined>;
  /** Show the redacted draft so the user can read all of it. */
  readonly showDraft: (markdown: string) => Promise<void>;
  /** Ask the user to choose one of the actions; undefined if dismissed. */
  readonly choose: (message: string, actions: readonly string[]) => Promise<string | undefined>;
  /** Open a link in the browser. */
  readonly openExternal: (url: string) => Promise<boolean>;
  /** Put text on the clipboard. */
  readonly copy: (text: string) => Promise<void>;
  /** Tell the user something. */
  readonly notify: (message: string) => void;
}

/** What happened. */
export type ReportIssueResult = "opened" | "copied" | "cancelled";

/** The label of the action that opens the issue. */
export const OPEN_ACTION = "Open on GitHub";
/** The label of the action that copies the report text. */
export const COPY_ACTION = "Copy text";

/** Ask the questions for one kind of report; undefined if the user dismissed any required one. */
async function gather(ui: ReportIssueUi, kind: FeedbackKind): Promise<FeedbackInput | undefined> {
  const title = (await ui.ask("Title (one line)"))?.trim();
  if (title === undefined || title === "") return undefined;
  const description = (await ui.ask(kind === "bug" ? "What happened?" : "What problem are you trying to solve?"))?.trim();
  if (description === undefined || description === "") return undefined;
  if (kind === "bug") {
    const expected = (await ui.ask("What did you expect instead?"))?.trim();
    if (expected === undefined || expected === "") return undefined;
    const steps = (await ui.ask("Steps or a minimal example to reproduce"))?.trim();
    if (steps === undefined || steps === "") return undefined;
    return { kind, title, description, expected, steps };
  }
  const proposal = (await ui.ask("What would you like to see? (optional)"))?.trim();
  return { kind, title, description, ...(proposal === undefined || proposal === "" ? {} : { proposal }) };
}

/**
 * Draft a report, show it, and let the user open it on GitHub or copy it.
 *
 * @param ui - The editor calls.
 * @param context - Package version and machine facts.
 * @returns What the user chose.
 */
export async function reportIssue(ui: ReportIssueUi, context: FeedbackContext): Promise<ReportIssueResult> {
  const kind = await ui.pickKind();
  if (kind === undefined) return "cancelled";
  const input = await gather(ui, kind);
  if (input === undefined) return "cancelled";
  const report = buildFeedbackReport(input, context);
  const link = feedbackUrl(report);
  await ui.showDraft(link.body);
  const choice = await ui.choose(
    "Draft ready. Nothing has been sent. Read it, then open the pre-filled issue on GitHub to submit it from your own account.",
    [OPEN_ACTION, COPY_ACTION],
  );
  if (choice === OPEN_ACTION) {
    if (await ui.openExternal(link.url)) return "opened";
    ui.notify("Could not open the browser. Nothing was sent; run the command again and choose Copy text.");
    return "cancelled";
  }
  if (choice === COPY_ACTION) {
    await ui.copy(link.body);
    ui.notify("Report text copied. Paste it into a new issue at https://github.com/" + report.owner + "/" + report.repo + "/issues/new/choose");
    return "copied";
  }
  return "cancelled";
}
