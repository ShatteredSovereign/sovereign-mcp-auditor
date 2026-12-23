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
  /** Commands registered through commands.registerCommand. */
  registered: new Map<string, (...args: unknown[]) => unknown>(),
  /** Calls to commands.executeCommand. */
  executed: [] as Array<{ command: string; args: unknown[] }>,
  /** URLs passed to env.openExternal. */
  opened: [] as string[],
  openResult: true,
  /** What the fake editor reports about itself (vscode.env). */
  uriScheme: "vscode" as unknown,
  appName: "Visual Studio Code" as unknown,
  reset(): void {
    this.messages = [];
    this.answers = [];
    this.registered = new Map();
    this.executed = [];
    this.opened = [];
    this.openResult = true;
    this.uriScheme = "vscode";
    this.appName = "Visual Studio Code";
  },
};

export const commands = {
  registerCommand(command: string, callback: (...args: unknown[]) => unknown): { dispose(): void } {
    fake.registered.set(command, callback);
    return { dispose: () => void fake.registered.delete(command) };
  },
  async executeCommand(command: string, ...args: unknown[]): Promise<unknown> {
    fake.executed.push({ command, args });
    return fake.registered.get(command)?.(...args);
  },
};

export const env = {
  get uriScheme(): unknown {
    return fake.uriScheme;
  },
  get appName(): unknown {
    return fake.appName;
  },
  async openExternal(uri: { toString(): string }): Promise<boolean> {
    fake.opened.push(uri.toString());
    return fake.openResult;
  },
};

export const Uri = {
  parse(value: string): { toString(): string } {
    return { toString: () => value };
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
