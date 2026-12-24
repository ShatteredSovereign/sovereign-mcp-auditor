/**
 * @file sourceStripper.ts
 * @description Blank out comments (and optionally string literal bodies) in
 * source code before pattern matching while preserving offsets and line breaks.
 */

export type SourceLanguage = "js" | "python" | "go" | "rust";

/** Both stripped views of a source file, preserving exact length and line breaks. */
export interface StrippedSource {
  /** Comments blanked out; string literals kept (for URLs, SQL, credentials and shell strings). */
  code: string;
  /** Comments and string literal contents blanked out; template/f-string expressions kept. */
  codeWithoutStrings: string;
}

const EXTENSION_LANGUAGE: Readonly<Record<string, SourceLanguage>> = {
  ".js": "js", ".mjs": "js", ".cjs": "js", ".ts": "js", ".mts": "js", ".cts": "js",
  ".py": "python", ".go": "go", ".rs": "rust",
};

/** The language whose comment syntax applies to a file extension; undefined if it is not scanned. */
export function languageFor(extension: string): SourceLanguage | undefined {
  return EXTENSION_LANGUAGE[extension.toLowerCase()];
}

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

function lineCommentEnd(text: string, i: number): number {
  const newline = text.indexOf("\n", i);
  return newline < 0 ? text.length : newline;
}

function commentEnd(text: string, i: number, language: SourceLanguage): number {
  if (language === "python") return text[i] === "#" ? lineCommentEnd(text, i) : -1;
  if (text.startsWith("//", i)) return lineCommentEnd(text, i);
  if (!text.startsWith("/*", i)) return -1;
  const close = text.indexOf("*/", i + 2);
  return close < 0 ? text.length : close + 2;
}

function isTriplePythonQuote(text: string, i: number, language: SourceLanguage): boolean {
  return language === "python" && (text.startsWith('"""', i) || text.startsWith("'''", i));
}

function stringOpener(text: string, i: number, language: SourceLanguage): string | undefined {
  if (isTriplePythonQuote(text, i, language)) return text.slice(i, i + 3);
  const ch = text.charAt(i);
  if (ch === '"') return ch;
  if (ch === "'" && language !== "rust") return ch;
  return ch === "`" && (language === "js" || language === "go") ? ch : undefined;
}

function isPythonFString(text: string, i: number): boolean {
  let j = i - 1;
  let hasF = false;
  for (let len = 0; j >= 0 && len < 2 && /[rRuUbBfF]/.test(text.charAt(j)); j -= 1, len += 1) {
    if (text[j] === "f" || text[j] === "F") hasF = true;
  }
  return hasF && (j < 0 || !/[\w$]/.test(text.charAt(j)));
}

interface ScanCtx {
  readonly text: string;
  readonly language: SourceLanguage;
  readonly code: string[];
  readonly noStrings: string[];
}

function pushBoth(ctx: ScanCtx, chunk: string): void {
  ctx.code.push(chunk);
  ctx.noStrings.push(chunk);
}

function updateBraceDepth(ch: string, depth: number): number {
  if (ch === "{") return depth + 1;
  return ch === "}" ? depth - 1 : depth;
}

function scanRange(ctx: ScanCtx, start: number, stopAtBrace: boolean): number {
  let i = start;
  let braceDepth = 0;
  while (i < ctx.text.length) {
    const skipped = trySkipCommentOrString(ctx, i);
    if (skipped >= 0) { i = skipped; continue; }
    const ch = ctx.text.charAt(i);
    pushBoth(ctx, ch);
    i += 1;
    if (stopAtBrace) {
      braceDepth = updateBraceDepth(ch, braceDepth);
      if (braceDepth < 0) return i;
    }
  }
  return i;
}

function trySkipCommentOrString(ctx: ScanCtx, i: number): number {
  const end = commentEnd(ctx.text, i, ctx.language);
  if (end >= 0) {
    pushBoth(ctx, blank(ctx.text.slice(i, end)));
    return end;
  }
  const quote = stringOpener(ctx.text, i, ctx.language);
  return quote ? scanString(ctx, i, quote) : -1;
}

function tryScanInterpolation(ctx: ScanCtx, i: number, jsTemplate: boolean, pyFString: boolean): number {
  if (jsTemplate && ctx.text.startsWith("${", i)) {
    pushBoth(ctx, "${");
    return scanRange(ctx, i + 2, true);
  }
  if (!pyFString || ctx.text[i] !== "{") return -1;
  if (ctx.text[i + 1] === "{") {
    ctx.code.push("{{");
    ctx.noStrings.push("  ");
    return i + 2;
  }
  pushBoth(ctx, "{");
  return scanRange(ctx, i + 1, true);
}

function stepStringChar(ctx: ScanCtx, i: number, opts: { quote: string; jsTemplate: boolean; pyFString: boolean }): { next: number; done: boolean } {
  if (ctx.text.startsWith(opts.quote, i)) {
    pushBoth(ctx, opts.quote);
    return { next: i + opts.quote.length, done: true };
  }
  if (ctx.text[i] === "\\" && !(ctx.language === "go" && opts.quote === "`")) {
    const esc = ctx.text.slice(i, Math.min(i + 2, ctx.text.length));
    ctx.code.push(esc);
    ctx.noStrings.push(blank(esc));
    return { next: i + esc.length, done: false };
  }
  if (ctx.text[i] === "\n" && opts.quote.length === 1 && opts.quote !== "`") return { next: i, done: true };
  const interpEnd = tryScanInterpolation(ctx, i, opts.jsTemplate, opts.pyFString);
  if (interpEnd >= 0) return { next: interpEnd, done: false };
  const ch = ctx.text.charAt(i);
  ctx.code.push(ch);
  ctx.noStrings.push(ch === "\n" ? "\n" : " ");
  return { next: i + 1, done: false };
}

function scanString(ctx: ScanCtx, start: number, quote: string): number {
  const opts = { quote, jsTemplate: ctx.language === "js" && quote === "`", pyFString: ctx.language === "python" && isPythonFString(ctx.text, start) };
  pushBoth(ctx, quote);
  let i = start + quote.length;
  while (i < ctx.text.length) {
    const step = stepStringChar(ctx, i, opts);
    i = step.next;
    if (step.done) return i;
  }
  return i;
}

/** Produce both stripped views of `text` in one linear pass. */
export function stripSource(text: string, language: SourceLanguage): StrippedSource {
  const ctx: ScanCtx = { text, language, code: [], noStrings: [] };
  scanRange(ctx, 0, false);
  return { code: ctx.code.join(""), codeWithoutStrings: ctx.noStrings.join("") };
}

/** `text` with every comment blanked out (same length, same line breaks). */
export function stripComments(text: string, language: SourceLanguage): string {
  return stripSource(text, language).code;
}
