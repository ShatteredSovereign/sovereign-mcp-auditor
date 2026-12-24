/**
 * @file tomlScalars.ts
 * @description Cursor, comment/whitespace skipping, string parsing, and scalar
 * decoding for {@link parseTomlSubset}.
 */

/** A TOML syntax or semantic error, with a 1-based line and column. */
export class TomlSubsetError extends Error {
  constructor(message: string, readonly line: number, readonly column: number) {
    super(`${message} at line ${line}, column ${column}`);
    this.name = "TomlSubsetError";
  }
}

const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };
const DEC = /^[+-]?(?:0|[1-9](?:_?[0-9])*)$/;
const HEX = /^0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*$/;
const OCT = /^0o[0-7](?:_?[0-7])*$/;
const BIN = /^0b[01](?:_?[01])*$/;
const FLOAT = /^[+-]?(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*)?(?:[eE][+-]?[0-9](?:_?[0-9])*)?$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?$/;
const TIME_RE = /^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;
const SPECIAL_NUMBERS: Record<string, number> = { inf: Infinity, "+inf": Infinity, "-inf": -Infinity, nan: NaN, "+nan": NaN, "-nan": NaN };
const MAX_ERROR_RAW_LEN = 40;
const MAX_MULTILINE_EXTRA_QUOTES = 2;
const DELIM_MULTILINE_LEN = 3;

function isControlChar(code: number, allowNewlines: boolean): boolean {
  if (code === 0x7f) return true;
  if (code >= 0x20 || code === 0x09) return false;
  return !(allowNewlines && (code === 0x0a || code === 0x0d));
}

function parseRadixNumber(raw: string, clean: string): number | undefined {
  if (DEC.test(raw)) return Number(clean);
  if (HEX.test(raw)) return parseInt(clean.slice(2), 16);
  if (OCT.test(raw)) return parseInt(clean.slice(2), 8);
  if (BIN.test(raw)) return parseInt(clean.slice(2), 2);
  return undefined;
}

/** Parse a TOML integer or float literal, returning undefined if not numeric. */
export function parseTomlNumber(raw: string): number | undefined {
  if (Object.prototype.hasOwnProperty.call(SPECIAL_NUMBERS, raw)) return SPECIAL_NUMBERS[raw];
  const clean = raw.replace(/_/g, "");
  const radix = parseRadixNumber(raw, clean);
  if (radix !== undefined) return radix;
  return FLOAT.test(raw) && /[.eE]/.test(raw) ? Number(clean) : undefined;
}

/** Low-level character cursor and scalar reader for TOML documents. */
export class TomlCursor {
  pos = 0;

  constructor(readonly text: string) {}

  fail(message: string, at = this.pos): never {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < at; i++) {
      const c = this.text.charCodeAt(i);
      const isBreak = c === 10 || (c === 13 && this.text.charCodeAt(i + 1) !== 10);
      if (isBreak) {
        line++;
        lineStart = i + 1;
      }
    }
    throw new TomlSubsetError(message, line, at - lineStart + 1);
  }

  peek(offset = 0): string {
    return this.text.charAt(this.pos + offset);
  }

  isNewline(at = this.pos): boolean {
    const c = this.text.charAt(at);
    return c === "\n" || (c === "\r" && this.text.charAt(at + 1) === "\n");
  }

  skipNewline(): void {
    this.pos += this.text.charAt(this.pos) === "\r" ? 2 : 1;
  }

  skipSpace(): void {
    while (this.peek() === " " || this.peek() === "\t") this.pos++;
  }

  skipComment(): void {
    while (this.pos < this.text.length && !this.isNewline() && this.peek() !== "\r") {
      if (isControlChar(this.text.charCodeAt(this.pos), false)) this.fail("A comment contains a control character");
      this.pos++;
    }
    if (this.peek() === "\r" && this.text.charAt(this.pos + 1) !== "\n") this.fail("A bare carriage return is not a line ending");
  }

  skipSpaceAndNewlines(): void {
    for (;;) {
      const before = this.pos;
      this.skipSpace();
      if (this.isNewline()) this.skipNewline();
      else if (this.peek() === "#") this.skipComment();
      else if (this.peek() === "\r") this.fail("A bare carriage return is not a line ending");
      if (this.pos === before) return;
    }
  }

  endOfStatement(): void {
    this.skipSpace();
    if (this.peek() === "#") this.skipComment();
    if (this.pos >= this.text.length) return;
    if (this.isNewline()) return this.skipNewline();
    if (this.peek() === "\r") this.fail("A bare carriage return is not a line ending");
    this.fail("Unexpected text after the value");
  }

  parseBasicString(multi: boolean): string {
    this.pos += multi ? DELIM_MULTILINE_LEN : 1;
    if (multi && this.isNewline()) this.skipNewline();
    let out = "";
    for (;;) {
      if (this.pos >= this.text.length) this.fail("Unclosed string");
      const step = this.stepBasicChar(multi);
      out += step.text;
      if (step.done) return out;
    }
  }

  private stepBasicChar(multi: boolean): { text: string; done: boolean } {
    const ch = this.text.charAt(this.pos);
    if (ch === '"') return this.readClosingQuotes('"', multi);
    if (ch === "\\") return { text: this.parseEscape(multi), done: false };
    if (this.isNewline() || ch === "\n") {
      if (!multi) this.fail("A string cannot span lines");
      this.skipNewline();
      return { text: "\n", done: false };
    }
    if (ch === "\r") this.fail("A bare carriage return is not allowed in a string");
    if (isControlChar(this.text.charCodeAt(this.pos), false)) this.fail("A string contains a control character");
    this.pos++;
    return { text: ch, done: false };
  }

  private readClosingQuotes(quote: string, multi: boolean): { text: string; done: boolean } {
    if (!multi) {
      this.pos++;
      return { text: "", done: true };
    }
    let quotes = 0;
    while (this.peek(quotes) === quote) quotes++;
    this.pos += quotes;
    if (quotes < DELIM_MULTILINE_LEN) return { text: quote.repeat(quotes), done: false };
    const extra = quotes - DELIM_MULTILINE_LEN;
    if (extra > MAX_MULTILINE_EXTRA_QUOTES) this.fail("Too many quotes before the end of a multi-line string");
    return { text: quote.repeat(extra), done: true };
  }

  private trimEscapedLineBreak(): void {
    this.skipSpace();
    if (!this.isNewline()) this.fail("A backslash in a string must start an escape");
    this.skipNewline();
    while (this.pos < this.text.length && this.skipTrimChar()) {
      // advance over whitespace and newlines
    }
  }

  private skipTrimChar(): boolean {
    if (this.isNewline()) {
      this.skipNewline();
      return true;
    }
    const ch = this.peek();
    if (ch === "\r") this.fail("A bare carriage return is not allowed in a string");
    if (ch === " " || ch === "\t") {
      this.pos++;
      return true;
    }
    return false;
  }

  private isLineTrimStart(): boolean {
    const ch = this.peek();
    return this.isNewline() || ch === " " || ch === "\t" || ch === "\r";
  }

  private parseEscape(multi: boolean): string {
    this.pos++;
    if (multi && this.isLineTrimStart()) {
      this.trimEscapedLineBreak();
      return "";
    }
    const ch = this.peek();
    const simple = ESCAPES[ch];
    if (simple !== undefined) {
      this.pos++;
      return simple;
    }
    if (ch === "u" || ch === "U") return this.parseUnicodeEscape(ch === "u" ? 4 : 8);
    this.fail("Unknown escape in a string");
  }

  private parseUnicodeEscape(n: number): string {
    const hex = this.text.slice(this.pos + 1, this.pos + 1 + n);
    if (hex.length !== n || !/^[0-9A-Fa-f]+$/.test(hex)) this.fail("Invalid Unicode escape");
    const code = parseInt(hex, 16);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) this.fail("A Unicode escape is not a Unicode scalar value");
    this.pos += 1 + n;
    return String.fromCodePoint(code);
  }

  parseLiteralString(multi: boolean): string {
    this.pos += multi ? DELIM_MULTILINE_LEN : 1;
    if (multi && this.isNewline()) this.skipNewline();
    const start = this.pos;
    let out = "";
    for (;;) {
      if (this.pos >= this.text.length) this.fail("Unclosed string", start - 1);
      const step = this.stepLiteralChar(multi);
      out += step.text;
      if (step.done) return out;
    }
  }

  private stepLiteralChar(multi: boolean): { text: string; done: boolean } {
    const ch = this.text.charAt(this.pos);
    if (ch === "'") return this.readClosingQuotes("'", multi);
    if (!multi && (ch === "\n" || this.isNewline())) this.fail("A string cannot span lines");
    if (ch === "\r" && this.text.charAt(this.pos + 1) !== "\n") this.fail("A bare carriage return is not allowed in a string");
    if (isControlChar(this.text.charCodeAt(this.pos), true)) this.fail("A string contains a control character");
    this.pos++;
    return { text: ch, done: false };
  }

  parseBareValue(): unknown {
    const start = this.pos;
    while (this.pos < this.text.length && !/[\s,\]}#]/.test(this.peek())) this.pos++;
    const raw = this.text.slice(start, this.pos);
    const decoded = decodeBareToken(raw);
    if (decoded !== undefined) return decoded;
    this.fail(raw === "" ? "Expected a value" : `'${raw.slice(0, MAX_ERROR_RAW_LEN)}' is not a value`, start);
  }
}

function decodeBareToken(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  const n = parseTomlNumber(raw);
  if (n !== undefined) return n;
  return DATETIME_RE.test(raw) || TIME_RE.test(raw) ? raw : undefined;
}
