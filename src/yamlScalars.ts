/**
 * @file yamlScalars.ts
 * @description Line tokenization, comment stripping, quoted-string decoding,
 * and YAML 1.1 plain-scalar resolution for {@link parseYamlSubset}.
 */

/** A YAML syntax error that makes the whole file unreadable, with a 1-based line. */
export class YamlSubsetError extends Error {
  constructor(message: string, readonly line: number) {
    super(`${message} at line ${line}`);
    this.name = "YamlSubsetError";
  }
}

/** Stands in for a top-level section the reader will not interpret. */
export class UnreadableSection {
  constructor(readonly reason: string) {}
}

/** Raised inside a section; turned into an {@link UnreadableSection} by the section loop. */
export class SectionError extends Error {
  constructor(message: string, line: number) {
    super(`${message} at line ${line}`);
  }
}

/** One non-blank, comment-stripped YAML content line. */
export interface YamlLine {
  readonly indent: number;
  readonly content: string;
  readonly line: number;
  readonly tab: boolean;
}

const BOOLEANS: Record<string, boolean> = Object.fromEntries([
  ...["yes", "Yes", "YES", "true", "True", "TRUE", "on", "On", "ON"].map((w) => [w, true] as const),
  ...["no", "No", "NO", "false", "False", "FALSE", "off", "Off", "OFF"].map((w) => [w, false] as const),
]);
const NULLS = new Set(["", "~", "null", "Null", "NULL"]);
const INT = /^[-+]?(?:0|[1-9][0-9_]*)$/;
const HEX_INT = /^[-+]?0x[0-9a-fA-F_]+$/;
const OCT_INT = /^[-+]?0[0-7_]+$/;
const BIN_INT = /^[-+]?0b[01_]+$/;
const FLOAT = /^[-+]?(?:[0-9][0-9_]*)?\.[0-9_]*(?:[eE][-+][0-9]+)?$/;
const DOUBLE_ESCAPES: Record<string, string> = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b",
  " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: "\u2028", P: "\u2029",
};
const HEX_ESCAPE_LENGTH: Record<string, number> = { x: 2, u: 4, U: 8 };

function isCommentStart(line: string, index: number): boolean {
  return line[index] === "#" && (index === 0 || line[index - 1] === " " || line[index - 1] === "\t");
}

function isQuoteOpen(line: string, index: number): boolean {
  const ch = line[index];
  return (ch === '"' || ch === "'") && (index === 0 || /[\s[{,:-]/.test(line.charAt(index - 1)));
}

/** Return `line` without a trailing `#` comment outside quotes. */
function advanceInsideQuote(line: string, i: number, quote: string): { next: number; quote: string | null } {
  const ch = line[i] ?? "";
  if (ch === "\\" && quote === '"') return { next: i + 1, quote };
  return { next: i, quote: ch === quote ? null : quote };
}

/** Return `line` without a trailing `#` comment outside quotes. */
export function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    if (quote) {
      ({ next: i, quote } = advanceInsideQuote(line, i, quote));
    } else if (isCommentStart(line, i)) {
      return line.slice(0, i);
    } else if (isQuoteOpen(line, i)) {
      quote = line[i] ?? null;
    }
  }
  return line;
}

function isDocMarker(indent: number, body: string): boolean {
  return indent === 0 && (body === "---" || body.startsWith("--- ") || body === "...");
}

/** Content lines of the document, comments and blank lines dropped. */
function parseRawYamlLine(rawLine: string, lineNo: number, seenContent: boolean): YamlLine | null {
  const content = stripComment(rawLine).trimEnd();
  const body = content.trimStart();
  if (body === "") return null;
  const lead = content.slice(0, content.length - body.length);
  if (isDocMarker(lead.length, body)) {
    if (seenContent) throw new YamlSubsetError("More than one YAML document", lineNo);
    return null;
  }
  if (lead.length === 0 && body.startsWith("%") && !seenContent) return null;
  return { indent: lead.length, content: body, line: lineNo, tab: lead.includes("\t") };
}

/** Split a YAML document into non-blank, comment-stripped content lines. */
export function toLines(text: string): YamlLine[] {
  const raw = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r\n|\r|\n/);
  const lines: YamlLine[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parseRawYamlLine(raw[i] ?? "", i + 1, lines.length > 0);
    if (parsed) lines.push(parsed);
  }
  return lines;
}

/** True when a trimmed line starts a YAML block sequence item. */
export function isSequenceItem(content: string): boolean {
  return content === "-" || content.startsWith("- ");
}

function isColonTerminator(content: string, index: number): boolean {
  return content[index] === ":" && (index + 1 === content.length || content[index + 1] === " ");
}

/** Index of the closing quote matching the quote at `start`, or -1 if unclosed on this line. */
function isEscapedQuoteAt(text: string, i: number, quote: string | undefined): boolean {
  return (quote === '"' && text[i] === "\\") || (quote === "'" && text[i] === "'" && text[i + 1] === "'");
}

/** Index of the closing quote matching the quote at `start`, or -1 if unclosed on this line. */
export function quotedEnd(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (isEscapedQuoteAt(text, i, quote)) { i++; continue; }
    if (text[i] === quote) return i;
  }
  return -1;
}

/** Where a block mapping key ends: the index of its `:`, or -1 when not `key: value`. */
function findUnquotedColon(content: string): number {
  for (let i = 0; i < content.length; i++) {
    if (isColonTerminator(content, i)) return i;
  }
  return -1;
}

/** Return the index of the mapping key's `:`, or -1 if the line is not `key: value`. */
export function keyColon(content: string): number {
  if (content.startsWith('"') || content.startsWith("'")) {
    const end = quotedEnd(content, 0);
    return end !== -1 && isColonTerminator(content, end + 1) ? end + 1 : -1;
  }
  return /^[[{]/.test(content) ? -1 : findUnquotedColon(content);
}

function decodeDoubleEscape(body: string, pos: number, line: number): { ch: string; nextPos: number } {
  const code = body.charAt(pos);
  const length = HEX_ESCAPE_LENGTH[code];
  if (length) {
    const hex = body.slice(pos + 1, pos + 1 + length);
    if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) throw new SectionError("Invalid escape", line);
    return { ch: String.fromCodePoint(parseInt(hex, 16)), nextPos: pos + length };
  }
  if (code in DOUBLE_ESCAPES) return { ch: DOUBLE_ESCAPES[code] ?? "", nextPos: pos };
  throw new SectionError(`Invalid escape '\\${code}'`, line);
}

/** Decode a single- or double-quoted YAML scalar on one line. */
export function decodeQuoted(raw: string, line: number): string {
  const body = raw.slice(1, -1);
  if (raw[0] === "'") return body.replace(/''/g, "'");
  let out = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "\\") {
      out += body[i];
      continue;
    }
    const decoded = decodeDoubleEscape(body, i + 1, line);
    out += decoded.ch;
    i = decoded.nextPos;
  }
  return out;
}

function parseSignedRadix(digits: string, prefixRe: RegExp, radix: number): number {
  const sign = digits.startsWith("-") ? -1 : 1;
  return sign * parseInt(digits.replace(prefixRe, ""), radix);
}

function resolveNumeric(text: string): number | undefined {
  const digits = text.replace(/_/g, "");
  if (INT.test(text)) return Number(digits);
  if (HEX_INT.test(text)) return parseSignedRadix(digits, /^[-+]?0x/, 16);
  if (BIN_INT.test(text)) return parseSignedRadix(digits, /^[-+]?0b/, 2);
  if (OCT_INT.test(text)) return parseSignedRadix(digits, /^[-+]?0/, 8);
  if (FLOAT.test(text) && /\d/.test(text)) return Number(digits);
  return undefined;
}

/** A plain scalar's value, typed as PyYAML's YAML 1.1 resolver types it. */
export function resolvePlain(text: string): unknown {
  if (NULLS.has(text)) return null;
  if (text in BOOLEANS) return BOOLEANS[text];
  const numeric = resolveNumeric(text);
  if (numeric !== undefined) return numeric;
  const special = text.toLowerCase();
  if (/^[-+]?\.inf$/.test(special)) return special.startsWith("-") ? -Infinity : Infinity;
  if (special === ".nan") return NaN;
  return text;
}
