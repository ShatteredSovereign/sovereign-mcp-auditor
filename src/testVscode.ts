/**
 * @file testVscode.ts
 * Minimal stand-in for the `vscode` module in unit and integration tests
 * (wired by the alias in vitest.config.mts). It records notifications and
 * answers them with whatever the test queued in `fake.answers`.
 */
export const fake = {
  messages: [] as Array<{ level: "info" | "warning" | "error"; text: string; items: string[] }>,
  /** Answers for the next notifications, in order; undefined means "dismissed". */
  answers: [] as Array<string | undefined>,
  reset(): void {
    this.messages = [];
    this.answers = [];
  },
};

function notify(level: "info" | "warning" | "error") {
  return async (text: string, ...items: unknown[]): Promise<string | undefined> => {
    const labels = items.filter((i): i is string => typeof i === "string");
    fake.messages.push({ level, text, items: labels });
    return fake.answers.shift();
  };
}

export const window = {
  showInformationMessage: notify("info"),
  showWarningMessage: notify("warning"),
  showErrorMessage: notify("error"),
};

export enum ViewColumn {
  Beside = -2,
}
