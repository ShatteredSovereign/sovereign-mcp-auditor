/**
 * @file json5.ts
 * @description Read JSON5 (https://spec.json5.org/), the format of OpenClaw's
 * `openclaw.json`, into a plain value. Read-only: no source positions, so
 * nothing in a JSON5 file is ever rewritten.
 *
 * Accepts what JSON5 adds to JSON: `//` and `/* *\/` comments, trailing
 * commas, unquoted (identifier) keys, single-quoted strings, escaped line
 * breaks in strings, hexadecimal numbers, leading or trailing decimal points,
 * a leading `+`, `Infinity` and `NaN`, and a leading byte-order mark.
 *
 * Hostile-input contract: nesting deeper than {@link MAX_NESTING} is a syntax
 * error (no stack overflow), a `"__proto__"` key is an ordinary own property,
 * and the scan is linear in the input length. No dependencies.
 */

import { MAX_NESTING, setOwn } from "./jsonc";

/** A JSON5 syntax error, with a 1-based line and column. */
export class Json5Error extends Error {
  constructor(message: string, readonly line: number, readonly column: number) {
    super(`${message} at line ${line}, column ${column}`);
    this.name = "Json5Error";
  }
}

const HEX = /[+-]?0[xX][0-9a-fA-F]+/y;
const DECIMAL = /[+-]?(?:Infinity|NaN|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y;
// ES5 IdentifierName, approximated with Unicode properties (plus $ and _); escapes in names are rare and rejected.
const IDENTIFIER = /[\p{L}\p{Nl}$_][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}$_\u200C\u200D]*/uy;
const LINE_TERMINATORS = new Set(["\n", "\r", "\u2028", "\u2029"]);
// White space JSON5 allows between tokens, besides line terminators.
const SPACE = new Set([" ", "\t", "\v", "\f", "\u00A0", "\uFEFF"]);
const SIMPLE_ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "0": "\0" };

class Parser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly text: string) {}

  parseDocument(): unknown {
    if (this.text.charCodeAt(0) === 0xfeff) this.pos = 1;
    this.skipTrivia();
    const value = this.parseValue();
    this.skipTrivia();
    if (this.pos < this.text.length) this.fail("Unexpected content after the value");
    return value;
  }

  private fail(message: string, at = this.pos): never {
    const before = this.text.slice(0, at);
    const line = before.split("\n").length;
    throw new Json5Error(message, line, at - (before.lastIndexOf("\n") + 1) + 1);
  }

  private skipComment(): boolean {
    const next = this.text[this.pos + 1];
    if (next === "/") {
      while (this.pos < this.text.length && !LINE_TERMINATORS.has(this.text.charAt(this.pos))) this.pos++;
      return true;
    }
    if (next !== "*") return false;
    const end = this.text.indexOf("*/", this.pos + 2);
    if (end === -1) this.fail("Unterminated comment");
    this.pos = end + 2;
    return true;
  }

  private skipTrivia(): void {
    while (this.pos < this.text.length) {
      const ch = this.text.charAt(this.pos);
      if (SPACE.has(ch) || LINE_TERMINATORS.has(ch) || /\p{Zs}/u.test(ch)) {
        this.pos++;
      } else if (ch === "/" && this.skipComment()) {
        // advanced past comment
      } else {
        return;
      }
    }
  }

  private parseValue(): unknown {
    const ch = this.text[this.pos];
    if (ch === "{" || ch === "[") return this.parseNested(ch);
    if (ch === '"' || ch === "'") return this.parseString();
    for (const [word, value] of [["true", true], ["false", false], ["null", null]] as const) {
      if (this.text.startsWith(word, this.pos)) {
        this.pos += word.length;
        return value;
      }
    }
    return this.parseNumber();
  }

  private parseNested(open: "{" | "["): unknown {
    if (++this.depth > MAX_NESTING) this.fail(`Nested more than ${MAX_NESTING} levels deep`);
    const value = open === "{" ? this.parseObject() : this.parseArray();
    this.depth--;
    return value;
  }

  private parseNumber(): number {
    for (const pattern of [HEX, DECIMAL]) {
      pattern.lastIndex = this.pos;
      const match = pattern.exec(this.text);
      if (!match) continue;
      this.pos += match[0].length;
      return toNumber(match[0]);
    }
    const ch = this.text[this.pos];
    return this.fail(ch === undefined ? "Unexpected end of file" : `Unexpected character '${ch}'`);
  }

  private readStringRun(): string {
    let end = this.pos + 1;
    while (end < this.text.length && !"\\\n\r'\"".includes(this.text.charAt(end))) end++;
    const slice = this.text.slice(this.pos, end);
    this.pos = end;
    return slice;
  }

  private parseString(): string {
    const quote = this.text[this.pos];
    const start = this.pos;
    this.pos++;
    let out = "";
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === quote) {
        this.pos++;
        return out;
      }
      if (ch === "\n" || ch === "\r") this.fail("Unterminated string", start);
      out += ch === "\\" ? this.parseEscape() : this.readStringRun();
    }
    return this.fail("Unterminated string", start);
  }

  private parseHexEscape(length: number): string {
    const hex = this.text.slice(this.pos, this.pos + length);
    if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) this.fail("Invalid escape");
    this.pos += length;
    return String.fromCharCode(parseInt(hex, 16));
  }

  private isOctalEscape(next: string): boolean {
    return /[1-9]/.test(next) || (next === "0" && /\d/.test(this.text[this.pos] ?? ""));
  }

  private resolveEscapeChar(next: string): string {
    if (this.isOctalEscape(next)) this.fail("Octal escapes are not allowed");
    if (next in SIMPLE_ESCAPES) return SIMPLE_ESCAPES[next] ?? next;
    return next === "x" || next === "u" ? this.parseHexEscape(next === "x" ? 2 : 4) : next;
  }

  private parseEscape(): string {
    const next = this.text[this.pos + 1];
    this.pos += 2;
    if (next === undefined) this.fail("Unterminated string");
    if (next === "\r" && this.text[this.pos] === "\n") this.pos++;
    return LINE_TERMINATORS.has(next) ? "" : this.resolveEscapeChar(next);
  }

  private parseKey(): string {
    const ch = this.text[this.pos];
    if (ch === '"' || ch === "'") return this.parseString();
    IDENTIFIER.lastIndex = this.pos;
    const match = IDENTIFIER.exec(this.text);
    if (!match) this.fail("Expected a property name");
    this.pos += match[0].length;
    return match[0];
  }

  private parseObject(): Record<string, unknown> {
    this.pos++; // {
    const result: Record<string, unknown> = {};
    this.skipTrivia();
    while (this.text[this.pos] !== "}") {
      const key = this.parseKey();
      this.skipTrivia();
      if (this.text[this.pos] !== ":") this.fail("Expected ':'");
      this.pos++;
      this.skipTrivia();
      setOwn(result, key, this.parseValue());
      this.skipSeparator("}");
    }
    this.pos++; // }
    return result;
  }

  private parseArray(): unknown[] {
    this.pos++; // [
    const items: unknown[] = [];
    this.skipTrivia();
    while (this.text[this.pos] !== "]") {
      items.push(this.parseValue());
      this.skipSeparator("]");
    }
    this.pos++; // ]
    return items;
  }

  /** After a member: a comma (trailing commas allowed) or the closing bracket. */
  private skipSeparator(close: "}" | "]"): void {
    this.skipTrivia();
    if (this.text[this.pos] === ",") {
      this.pos++;
      this.skipTrivia();
    } else if (this.text[this.pos] !== close) {
      this.fail(this.pos >= this.text.length ? "Unexpected end of file" : `Expected ',' or '${close}'`);
    }
  }
}

function toNumber(literal: string): number {
  const sign = literal.startsWith("-") ? -1 : 1;
  const unsigned = literal.replace(/^[+-]/, "");
  if (/^0[xX]/.test(unsigned)) return sign * parseInt(unsigned.slice(2), 16);
  return sign * Number(unsigned);
}

/**
 * Parse JSON5 text into a plain value.
 *
 * @throws {Json5Error} on a syntax error
 */
export function parseJson5(text: string): unknown {
  return new Parser(text).parseDocument();
}
