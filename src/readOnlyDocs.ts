/**
 * @file readOnlyDocs.ts
 * @description Shows text the auditor generates (tool definitions, diffs,
 * reports) in ordinary read-only editor tabs.
 *
 * Why editor tabs and not the webview: the text often comes straight from an
 * untrusted MCP server. A text document is never interpreted as HTML or
 * script, needs no escaping to be safe, and gets the editor's search, copy
 * and diff for free. Untitled documents would work too, but they are
 * editable and ask to be saved when closed.
 *
 * Only the most recent documents are kept in memory; an older tab that VS
 * Code asks to reload shows a short note instead of its text.
 */

import * as vscode from "vscode";

const SCHEME = "sovereign-mcp-auditor";
const MAX_DOCUMENTS = 50;

/** Helper for opening and diffing read-only virtual documents in VS Code. */
export interface ReadOnlyDocs {
  /** Open `text` in a read-only tab titled `title`. */
  show(title: string, text: string, language?: string): Promise<void>;
  /** Open a read-only side-by-side diff of `before` and `after`. */
  diff(title: string, before: string, after: string, language?: string): Promise<void>;
}

/** Register the document provider for this extension's lifetime. */
export function registerReadOnlyDocs(context: vscode.ExtensionContext): ReadOnlyDocs {
  const texts = new Map<string, string>();
  let counter = 0;

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      provideTextDocumentContent: (uri) => texts.get(uri.toString()) ?? "(This view has expired. Open it again from the notification or command.)",
    })
  );

  /** A fresh URI per document, so two views with the same title never share text. */
  function store(title: string, text: string): vscode.Uri {
    // eslint-disable-next-line no-control-regex -- matching control characters is the point
    const safeTitle = title.replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, "_").slice(0, 120);
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${++counter}/${safeTitle}` });
    texts.set(uri.toString(), text);
    while (texts.size > MAX_DOCUMENTS) texts.delete(texts.keys().next().value as string);
    return uri;
  }

  async function open(uri: vscode.Uri, language: string | undefined): Promise<void> {
    const document = await vscode.workspace.openTextDocument(uri);
    if (language) await vscode.languages.setTextDocumentLanguage(document, language);
    await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
  }

  return {
    async show(title, text, language) {
      await open(store(title, text), language);
    },
    async diff(title, before, after, language) {
      const left = store(`${title} (before)`, before);
      const right = store(`${title} (after)`, after);
      await vscode.commands.executeCommand("vscode.diff", left, right, title, { preview: true, viewColumn: vscode.ViewColumn.Beside });
      if (language) await applyLanguages([left, right], language);
    },
  };
}

async function applyLanguages(uris: readonly vscode.Uri[], language: string): Promise<void> {
  for (const uri of uris) {
    const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (document) await vscode.languages.setTextDocumentLanguage(document, language);
  }
}
