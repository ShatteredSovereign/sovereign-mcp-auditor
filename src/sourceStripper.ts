/**
 * @file sourceStripper.ts
 * @description Blank out comments in source code before pattern matching, so
 * a doc link or a commented-out call is not reported as behaviour. Every
 * character of a comment becomes a space and newlines stay where they are, so
 * offsets and line numbers still point at the original text. String literals
 * are kept: they are where URLs, SQL and credentials actually live.
 *
 * This is a lexer for comments and strings only, not a parser. Known gaps:
 * a JavaScript regex literal that contains a quote or `//` can confuse it,
 * and so can raw strings in Rust (`r#"..."#`) and Go (backquotes are treated
 * as strings, which is right).
 */

export type SourceLanguage = "js" | "python" | "go" | "rust";

/** The language whose comment syntax applies to a file extension; undefined if it is not scanned. */
export function languageFor(extension: string): SourceLanguage | undefined {
  switch (extension.toLowerCase()) {
    case ".js":
    case ".mjs":
    case ".cjs":
    case ".ts":
    case ".mts":
    case ".cts":
      return "js";
    case ".py":
      return "python";
    case ".go":
      return "go";
    case ".rs":
      return "rust";
    default:
      return undefined;
  }
}

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** Index just past the string literal opening at `start` (or the end of the text if it never closes). */
function skipString(text: string, start: number, quote: string): number {
  let i = start + quote.length;
  while (i < text.length) {
    if (text.startsWith(quote, i)) return i + quote.length;
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    // Single-line strings end at a newline; template, triple-quoted and Go raw strings do not.
    if (text[i] === "\n" && quote.length === 1 && quote !== "`") return i;
    i += 1;
  }
  return text.length;
}

/** Where the comment opening at `i` ends (exclusive), or -1 if no comment opens there. */
function commentEnd(text: string, i: number, language: SourceLanguage): number {
  const hashComment = language === "python";
  if (hashComment && text[i] === "#") {
    const newline = text.indexOf("\n", i);
    return newline < 0 ? text.length : newline;
  }
  if (!hashComment && text.startsWith("//", i)) {
    const newline = text.indexOf("\n", i);
    return newline < 0 ? text.length : newline;
  }
  if (!hashComment && text.startsWith("/*", i)) {
    const close = text.indexOf("*/", i + 2);
    return close < 0 ? text.length : close + 2;
  }
  return -1;
}

/** The quote that opens a string literal at `i`, if any. */
function stringOpener(text: string, i: number, language: SourceLanguage): string | undefined {
  if (language === "python" && (text.startsWith('"""', i) || text.startsWith("'''", i))) return text.slice(i, i + 3);
  const ch = text[i];
  if (ch === '"') return ch;
  if (ch === "'" && language !== "rust") return ch; // In Rust, ' starts a char or a lifetime.
  if (ch === "`" && (language === "js" || language === "go")) return ch;
  return undefined;
}

/** `text` with every comment blanked out (same length, same line breaks). */
export function stripComments(text: string, language: SourceLanguage): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const end = commentEnd(text, i, language);
    if (end >= 0) {
      out += blank(text.slice(i, end));
      i = end;
      continue;
    }
    const quote = stringOpener(text, i, language);
    if (quote) {
      const close = skipString(text, i, quote);
      out += text.slice(i, close);
      i = close;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}
