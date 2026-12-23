/**
 * @file marketplaceReview.ts
 * @description Picks the review page for "Rate on Marketplace": the VS Code
 * Marketplace by default, Open VSX in editors that install extensions from
 * Open VSX.
 *
 * Pure: no VS Code import, no I/O, no network. The caller passes
 * `vscode.env.uriScheme` and `vscode.env.appName`; opening the URL is the
 * caller's job.
 *
 * Detection is deliberately conservative. An editor counts as Open VSX-backed
 * only when its URI scheme is a known Open VSX scheme, or its application name
 * contains a known product name as a whole word. Anything else, including VS
 * Code, VS Code Insiders and unknown editors, gets the Marketplace.
 */

export const MARKETPLACE_REVIEW_URL =
  "https://marketplace.visualstudio.com/items?itemName=TylerTolbert.sovereign-mcp-auditor&ssr=false#review-details";

export const OPEN_VSX_REVIEW_URL = "https://open-vsx.org/extension/TylerTolbert/sovereign-mcp-auditor/reviews";

/** URI schemes (`vscode.env.uriScheme`) of editors that use Open VSX. */
export const OPEN_VSX_URI_SCHEMES: ReadonlySet<string> = new Set([
  "vscodium",
  "codium",
  "cursor",
  "windsurf",
  "positron",
  "theia",
  "trae",
  "kiro",
]);

/** Product names looked for as whole words in `vscode.env.appName`. */
export const OPEN_VSX_APP_NAMES: readonly string[] = [
  "vscodium",
  "codium",
  "cursor",
  "windsurf",
  "positron",
  "theia",
  "trae",
  "kiro",
];

/** What the editor reports about itself. Either field may be missing. */
export interface EditorIdentity {
  readonly uriScheme?: unknown;
  readonly appName?: unknown;
}

/**
 * Lowercase, compatibility-normalize, drop format characters (zero-width
 * joiners, direction marks, the BOM) and bound the length, so look-alike or
 * padded names compare like plain ASCII and a huge name costs bounded work.
 */
function normalize(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.slice(0, 256).normalize("NFKC").replace(/\p{Cf}/gu, "").trim().toLowerCase();
}

/** True when the editor installs extensions from Open VSX rather than the Marketplace. */
export function isOpenVsxEditor(editor: EditorIdentity): boolean {
  const scheme = normalize(editor.uriScheme);
  if (OPEN_VSX_URI_SCHEMES.has(scheme)) return true;
  const words = new Set(normalize(editor.appName).split(/[^a-z0-9]+/).filter((w) => w.length > 0));
  return OPEN_VSX_APP_NAMES.some((name) => words.has(name));
}

/** The review page to open for this editor. */
export function reviewUrlFor(editor: EditorIdentity): string {
  return isOpenVsxEditor(editor) ? OPEN_VSX_REVIEW_URL : MARKETPLACE_REVIEW_URL;
}
