/**
 * @file sourceStripper.ts
 * @description Blank out comments (and optionally string literal bodies) in
 * source code before pattern matching, so a doc link, commented-out call, or
 * help message string is not reported as executable code. Every blanked
 * character becomes a space and newlines stay where they are, so offsets and
 * line numbers still point at the original text.
 *
 * Template interpolations (`\${...}` in JS/TS and `{...}` in Python f-strings)
 * are kept intact even when string bodies are blanked, so executable code
 * inside an interpolation cannot evade detection.
 *
 * This is a lexer for comments and strings only, not a parser. Known gaps:
 * a JavaScript regex literal that contains a quote or `//` can confuse it,
 * and so can raw strings in Rust (`r#"..."#`) and Go (backquotes are treated
 * as strings, which is right).
 */

export type SourceLanguage = "js" | "python" | "go" | "rust";

/** Both stripped views of a source file, preserving exact length and line breaks. */
export interface StrippedSource {
  /** Comments blanked out; string literals kept (for URLs, SQL, credentials and shell strings). */
  code: string;
  /** Comments and string literal contents blanked out; template/f-string expressions kept. */
  codeWithoutStrings: string;
}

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
  const ch = text.charAt(i);
  if (ch === '"') return ch;
  if (ch === "'" && language !== "rust") return ch; // In Rust, ' starts a char or a lifetime.
  if (ch === "`" && (language === "js" || language === "go")) return ch;
  return undefined;
}

/** True when a Python string opening at `i` has an f-string prefix (`f`, `rf`, `fr`, case-insensitive). */
function isPythonFString(text: string, i: number): boolean {
  let j = i - 1;
  let hasF = false;
  let prefixLen = 0;
  while (j >= 0 && prefixLen < 2 && /[rRuUbBfF]/.test(text.charAt(j))) {
    if (text[j] === "f" || text[j] === "F") hasF = true;
    j -= 1;
    prefixLen += 1;
  }
  if (!hasF) return false;
  return j < 0 || !/[\w$]/.test(text.charAt(j));
}

interface ScanOut {
  code: string[];
  noStrings: string[];
}

/** Push a code fragment into both views (comments blanked). */
function scanRange(text: string, start: number, language: SourceLanguage, out: ScanOut, stopAtBrace: boolean): number {
  let i = start;
  let braceDepth = 0;
  while (i < text.length) {
    const end = commentEnd(text, i, language);
    if (end >= 0) {
      const b = blank(text.slice(i, end));
      out.code.push(b);
      out.noStrings.push(b);
      i = end;
      continue;
    }
    const quote = stringOpener(text, i, language);
    if (quote) {
      i = scanString(text, i, quote, language, out);
      continue;
    }
    const ch = text.charAt(i);
    if (stopAtBrace) {
      if (ch === "{") braceDepth += 1;
      else if (ch === "}") {
        out.code.push(ch);
        out.noStrings.push(ch);
        if (braceDepth === 0) return i + 1;
        braceDepth -= 1;
        i += 1;
        continue;
      }
    }
    out.code.push(ch);
    out.noStrings.push(ch);
    i += 1;
  }
  return i;
}

/** Scan one string literal opening at `start`, blanking its literal text in `out.noStrings` while keeping interpolations. */
function scanString(text: string, start: number, quote: string, language: SourceLanguage, out: ScanOut): number {
  const jsTemplate = language === "js" && quote === "`";
  const pyFString = language === "python" && isPythonFString(text, start);
  out.code.push(quote);
  out.noStrings.push(quote);
  let i = start + quote.length;

  while (i < text.length) {
    if (text.startsWith(quote, i)) {
      out.code.push(quote);
      out.noStrings.push(quote);
      return i + quote.length;
    }
    if (text[i] === "\\" && !(language === "go" && quote === "`")) {
      const esc = text.slice(i, Math.min(i + 2, text.length));
      out.code.push(esc);
      out.noStrings.push(blank(esc));
      i += esc.length;
      continue;
    }
    if (text[i] === "\n" && quote.length === 1 && quote !== "`") {
      return i;
    }
    if (jsTemplate && text.startsWith("${", i)) {
      out.code.push("${");
      out.noStrings.push("${");
      i = scanRange(text, i + 2, language, out, true);
      continue;
    }
    if (pyFString && text[i] === "{") {
      if (text[i + 1] === "{") {
        out.code.push("{{");
        out.noStrings.push("  ");
        i += 2;
        continue;
      }
      out.code.push("{");
      out.noStrings.push("{");
      i = scanRange(text, i + 1, language, out, true);
      continue;
    }
    const ch = text.charAt(i);
    out.code.push(ch);
    out.noStrings.push(ch === "\n" ? "\n" : " ");
    i += 1;
  }
  return i;
}

/** Produce both stripped views of `text` in one linear pass. */
export function stripSource(text: string, language: SourceLanguage): StrippedSource {
  const out: ScanOut = { code: [], noStrings: [] };
  scanRange(text, 0, language, out, false);
  return { code: out.code.join(""), codeWithoutStrings: out.noStrings.join("") };
}

/** `text` with every comment blanked out (same length, same line breaks). */
export function stripComments(text: string, language: SourceLanguage): string {
  return stripSource(text, language).code;
}
