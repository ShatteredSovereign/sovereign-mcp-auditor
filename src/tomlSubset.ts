/**
 * @file tomlSubset.ts
 * @description Read TOML config files (Grok Build's `config.toml`, whose MCP
 * servers sit under `[mcp_servers.<name>]`) without a TOML dependency.
 * Read-only.
 *
 * Read: comments, bare and quoted keys, dotted keys, `[table]` and
 * `[[array of tables]]` headers (dotted and quoted), basic and literal strings
 * and their multi-line forms, integers (decimal, hex, octal, binary, with
 * underscores), floats (`inf`, `nan`), booleans, and arrays and inline tables,
 * including ones spread over several lines. Date-times are kept as their text.
 *
 * Checked as TOML 1.0 requires: a key defined twice, a table defined twice, a
 * value redefined as a table, extending an inline table or a table that an
 * inline table or array of tables created implicitly, and text after a value
 * on the same line are all errors.
 *
 * Hostile-input contract: files over {@link MAX_TOML_CHARS} characters and
 * values or tables nested deeper than {@link MAX_TOML_DEPTH} are refused with a
 * {@link TomlSubsetError} (no stack overflow); every loop advances, so the work
 * is linear in the input apart from bounded depth walks; `__proto__` keys are
 * ordinary own properties. Nothing but {@link TomlSubsetError} escapes.
 */

import { setOwn } from "./jsonc";

/** A TOML syntax or semantic error, with a 1-based line and column. */
export class TomlSubsetError extends Error {
  constructor(message: string, readonly line: number, readonly column: number) {
    super(`${message} at line ${line}, column ${column}`);
    this.name = "TomlSubsetError";
  }
}

/**
 * Longest input read. configFile.ts already refuses files over 64 MiB; this
 * bound also protects callers that parse text directly.
 */
export const MAX_TOML_CHARS = 64 * 1024 * 1024;

/**
 * Deepest nesting of arrays, inline tables and dotted keys. Real configs nest
 * a handful of levels; the cap keeps the recursive value reader off the stack
 * limit.
 */
export const MAX_TOML_DEPTH = 100;

type TableKind = "explicit" | "implicit" | "dotted" | "array";

/** A table with its TOML definition state, kept apart from the plain object callers see. */
class Table {
  readonly values: Record<string, unknown> = {};
  readonly children = new Map<string, Table>();
  readonly arrays = new Map<string, Table[]>();
  constructor(public kind: TableKind) {}
}

const BARE_KEY = /[A-Za-z0-9_-]/;
const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };

class Parser {
  private pos = 0;
  private depth = 0;
  private readonly root = new Table("explicit");
  private current = this.root;

  constructor(private readonly text: string) {}

  parse(): Record<string, unknown> {
    if (this.text.length > MAX_TOML_CHARS) throw new TomlSubsetError(`The file is longer than ${MAX_TOML_CHARS} characters`, 1, 1);
    if (this.text.charCodeAt(0) === 0xfeff) this.pos = 1;
    while (this.pos < this.text.length) {
      this.skipSpaceAndNewlines();
      if (this.pos >= this.text.length) break;
      const ch = this.text.charAt(this.pos);
      if (ch === "#") {
        this.skipComment();
      } else if (ch === "[") {
        this.parseHeader();
        this.endOfStatement();
      } else {
        this.parseKeyValue(this.current);
        this.endOfStatement();
      }
    }
    return this.plain(this.root);
  }

  /** The plain object for a table: sub-tables and arrays of tables become objects and arrays. */
  private plain(table: Table): Record<string, unknown> {
    const out = table.values;
    for (const [key, child] of table.children) if (!Object.prototype.hasOwnProperty.call(out, key)) setOwn(out, key, this.plain(child));
    for (const [key, list] of table.arrays) if (!Object.prototype.hasOwnProperty.call(out, key)) setOwn(out, key, list.map((t) => this.plain(t)));
    return out;
  }

  // ---- positions and errors -------------------------------------------------

  private fail(message: string, at = this.pos): never {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < at; i++) {
      const c = this.text.charCodeAt(i);
      if (c === 10) {
        line++;
        lineStart = i + 1;
      } else if (c === 13 && this.text.charCodeAt(i + 1) !== 10) {
        line++;
        lineStart = i + 1;
      }
    }
    throw new TomlSubsetError(message, line, at - lineStart + 1);
  }

  private peek(offset = 0): string {
    return this.text.charAt(this.pos + offset);
  }

  private isNewline(at = this.pos): boolean {
    const c = this.text.charAt(at);
    return c === "\n" || (c === "\r" && this.text.charAt(at + 1) === "\n");
  }

  private skipNewline(): void {
    this.pos += this.text.charAt(this.pos) === "\r" ? 2 : 1;
  }

  /** Spaces and tabs. */
  private skipSpace(): void {
    while (this.peek() === " " || this.peek() === "\t") this.pos++;
  }

  private skipComment(): void {
    while (this.pos < this.text.length && !this.isNewline() && this.peek() !== "\r") {
      const c = this.text.charCodeAt(this.pos);
      if ((c < 0x20 && c !== 0x09) || c === 0x7f) this.fail("A comment contains a control character");
      this.pos++;
    }
    if (this.peek() === "\r" && this.text.charAt(this.pos + 1) !== "\n") this.fail("A bare carriage return is not a line ending");
  }

  /** White space, newlines and comments, as allowed between array elements. */
  private skipSpaceAndNewlines(): void {
    for (;;) {
      const before = this.pos;
      this.skipSpace();
      if (this.isNewline()) this.skipNewline();
      else if (this.peek() === "#") this.skipComment();
      else if (this.peek() === "\r") this.fail("A bare carriage return is not a line ending");
      if (this.pos === before) return;
    }
  }

  /** After a statement: spaces, an optional comment, then a newline or the end. */
  private endOfStatement(): void {
    this.skipSpace();
    if (this.peek() === "#") this.skipComment();
    if (this.pos >= this.text.length) return;
    if (this.isNewline()) return this.skipNewline();
    if (this.peek() === "\r") this.fail("A bare carriage return is not a line ending");
    this.fail("Unexpected text after the value");
  }

  // ---- keys and headers -----------------------------------------------------

  /** One key part: bare, basic-quoted or literal-quoted. */
  private parseKeyPart(): string {
    const ch = this.peek();
    if (ch === '"') return this.parseBasicString(false);
    if (ch === "'") return this.parseLiteralString(false);
    const start = this.pos;
    while (BARE_KEY.test(this.peek()) && this.pos < this.text.length) this.pos++;
    if (this.pos === start) this.fail("Expected a key");
    return this.text.slice(start, this.pos);
  }

  /** A possibly dotted key, as parts. */
  private parseKey(): string[] {
    const parts = [this.parseKeyPart()];
    for (;;) {
      this.skipSpace();
      if (this.peek() !== ".") return parts;
      this.pos++;
      this.skipSpace();
      parts.push(this.parseKeyPart());
      if (parts.length > MAX_TOML_DEPTH) this.fail(`Keys are nested deeper than ${MAX_TOML_DEPTH} levels`);
    }
  }

  private parseHeader(): void {
    const array = this.peek(1) === "[";
    this.pos += array ? 2 : 1;
    this.skipSpace();
    const parts = this.parseKey();
    this.skipSpace();
    const close = array ? "]]" : "]";
    if (!this.text.startsWith(close, this.pos)) this.fail(`Expected '${close}' to close the table header`);
    this.pos += close.length;
    this.current = array ? this.openArrayTable(parts) : this.openTable(parts);
  }

  /** Walk to the table named by `parts` without the last part, creating implicit tables. */
  private descend(parts: readonly string[], forHeader: boolean): Table {
    let table = this.root;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i] as string;
      const list = table.arrays.get(key);
      if (list) {
        table = list[list.length - 1] as Table;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(table.values, key)) this.fail(`'${key}' is already a value, not a table`);
      let child = table.children.get(key);
      if (!child) {
        child = new Table("implicit");
        table.children.set(key, child);
      } else if (child.kind === "dotted" && forHeader) {
        // A table made by dotted keys may be opened once with a header.
        child.kind = "explicit";
        continue;
      } else if (child.kind === "dotted" || child.kind === "array") {
        this.fail(`'${key}' cannot be extended here`);
      }
      table = child;
    }
    return table;
  }

  private openTable(parts: readonly string[]): Table {
    const parent = this.descend(parts, true);
    const key = parts[parts.length - 1] as string;
    if (parent.arrays.has(key)) this.fail(`'${key}' is an array of tables`);
    if (Object.prototype.hasOwnProperty.call(parent.values, key)) this.fail(`'${key}' is already a value, not a table`);
    const existing = parent.children.get(key);
    if (!existing) {
      const created = new Table("explicit");
      parent.children.set(key, created);
      return created;
    }
    if (existing.kind === "implicit") {
      existing.kind = "explicit";
      return existing;
    }
    this.fail(`Table '${parts.join(".")}' is defined more than once`);
  }

  private openArrayTable(parts: readonly string[]): Table {
    const parent = this.descend(parts, true);
    const key = parts[parts.length - 1] as string;
    if (parent.children.has(key) || Object.prototype.hasOwnProperty.call(parent.values, key)) this.fail(`'${key}' is not an array of tables`);
    const list = parent.arrays.get(key) ?? [];
    parent.arrays.set(key, list);
    const created = new Table("array");
    list.push(created);
    return created;
  }

  private parseKeyValue(table: Table): void {
    const parts = this.parseKey();
    this.skipSpace();
    if (this.peek() !== "=") this.fail("Expected '=' after the key");
    this.pos++;
    this.skipSpace();

    // Dotted keys create (or reuse) dotted tables, which may not be reopened otherwise.
    let target = table;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i] as string;
      if (target.arrays.has(key)) this.fail(`'${key}' is an array of tables`);
      if (Object.prototype.hasOwnProperty.call(target.values, key)) {
        // Inline tables are stored as plain objects, and TOML never lets a later key extend one.
        this.fail(`'${key}' is already a value, not a table`);
      }
      let child = target.children.get(key);
      if (!child) {
        child = new Table("dotted");
        target.children.set(key, child);
      } else if (child.kind !== "dotted") {
        this.fail(`'${key}' cannot be extended with a dotted key`);
      }
      target = child;
    }
    const key = parts[parts.length - 1] as string;
    if (target.children.has(key) || target.arrays.has(key) || Object.prototype.hasOwnProperty.call(target.values, key)) {
      this.fail(`'${key}' is defined more than once`);
    }
    setOwn(target.values, key, this.parseValue());
  }

  // ---- values ---------------------------------------------------------------

  private enter(): void {
    if (++this.depth > MAX_TOML_DEPTH) this.fail(`Values are nested deeper than ${MAX_TOML_DEPTH} levels`);
  }

  private parseValue(): unknown {
    const ch = this.peek();
    if (ch === '"') return this.text.startsWith('"""', this.pos) ? this.parseBasicString(true) : this.parseBasicString(false);
    if (ch === "'") return this.text.startsWith("'''", this.pos) ? this.parseLiteralString(true) : this.parseLiteralString(false);
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseInlineTable();
    return this.parseBareValue();
  }

  private parseArray(): unknown[] {
    this.enter();
    this.pos++;
    const items: unknown[] = [];
    for (;;) {
      this.skipSpaceAndNewlines();
      if (this.peek() === "]") {
        this.pos++;
        this.depth--;
        return items;
      }
      if (this.pos >= this.text.length) this.fail("Unclosed array");
      items.push(this.parseValue());
      this.skipSpaceAndNewlines();
      if (this.peek() === ",") this.pos++;
      else if (this.peek() !== "]") this.fail("Expected ',' or ']' in the array");
    }
  }

  private parseInlineTable(): Record<string, unknown> {
    this.enter();
    this.pos++;
    const table = new Table("dotted");
    for (;;) {
      this.skipSpace();
      if (this.peek() === "}") break;
      if (this.pos >= this.text.length || this.isNewline()) this.fail("Unclosed inline table");
      this.parseKeyValue(table);
      this.skipSpace();
      if (this.peek() === ",") {
        this.pos++;
        this.skipSpace();
        if (this.peek() === "}") this.fail("An inline table cannot end with a comma");
      } else if (this.peek() !== "}") this.fail("Expected ',' or '}' in the inline table");
    }
    this.pos++;
    this.depth--;
    const plain = this.plain(table);
    return plain;
  }

  private parseBasicString(multi: boolean): string {
    this.pos += multi ? 3 : 1;
    if (multi && this.isNewline()) this.skipNewline();
    let out = "";
    for (;;) {
      if (this.pos >= this.text.length) this.fail("Unclosed string");
      const ch = this.text.charAt(this.pos);
      if (ch === '"') {
        if (!multi) {
          this.pos++;
          return out;
        }
        // Up to two quotes may appear before the closing delimiter.
        let quotes = 0;
        while (this.peek(quotes) === '"') quotes++;
        if (quotes >= 3) {
          out += '"'.repeat(quotes - 3 > 2 ? 2 : quotes - 3);
          if (quotes - 3 > 2) this.fail("Too many quotes before the end of a multi-line string");
          this.pos += quotes;
          return out;
        }
        out += '"'.repeat(quotes);
        this.pos += quotes;
        continue;
      }
      if (ch === "\\") {
        out += this.parseEscape(multi);
        continue;
      }
      if (this.isNewline() || ch === "\n") {
        if (!multi) this.fail("A string cannot span lines");
        out += "\n";
        this.skipNewline();
        continue;
      }
      if (ch === "\r") this.fail("A bare carriage return is not allowed in a string");
      const c = this.text.charCodeAt(this.pos);
      if ((c < 0x20 && c !== 0x09) || c === 0x7f) this.fail("A string contains a control character");
      out += ch;
      this.pos++;
    }
  }

  /** In a multi-line basic string, a backslash before white space and a newline trims them all. */
  private trimEscapedLineBreak(): void {
    this.skipSpace();
    if (!this.isNewline()) this.fail("A backslash in a string must start an escape");
    this.skipNewline();
    for (;;) {
      const before = this.pos;
      while ((this.peek() === " " || this.peek() === "\t" || this.isNewline() || this.peek() === "\r") && this.pos < this.text.length) {
        if (this.isNewline()) this.skipNewline();
        else if (this.peek() === "\r") this.fail("A bare carriage return is not allowed in a string");
        else this.pos++;
      }
      if (this.pos === before) return;
    }
  }

  private parseEscape(multi: boolean): string {
    this.pos++;
    const ch = this.peek();
    if (multi && (this.isNewline() || ch === " " || ch === "\t" || ch === "\r")) {
      this.trimEscapedLineBreak();
      return "";
    }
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

  private parseLiteralString(multi: boolean): string {
    this.pos += multi ? 3 : 1;
    if (multi && this.isNewline()) this.skipNewline();
    const start = this.pos;
    for (;;) {
      if (this.pos >= this.text.length) this.fail("Unclosed string", start - 1);
      const ch = this.text.charAt(this.pos);
      if (ch === "'") {
        if (!multi) {
          const out = this.text.slice(start, this.pos);
          this.pos++;
          return out;
        }
        let quotes = 0;
        while (this.peek(quotes) === "'") quotes++;
        if (quotes >= 3) {
          if (quotes - 3 > 2) this.fail("Too many quotes before the end of a multi-line string");
          const out = this.text.slice(start, this.pos) + "'".repeat(quotes - 3);
          this.pos += quotes;
          return out;
        }
        this.pos += quotes;
        continue;
      }
      if ((ch === "\n" || this.isNewline()) && !multi) this.fail("A string cannot span lines");
      this.checkLiteralChar(ch);
      this.pos++;
    }
  }

  private checkLiteralChar(ch: string): void {
    if (ch === "\r" && this.text.charAt(this.pos + 1) !== "\n") this.fail("A bare carriage return is not allowed in a string");
    const c = this.text.charCodeAt(this.pos);
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0x7f) this.fail("A string contains a control character");
  }

  /** Numbers, booleans and date-times (kept as text). */
  private parseBareValue(): unknown {
    const start = this.pos;
    while (this.pos < this.text.length && !/[\s,\]}#]/.test(this.peek())) this.pos++;
    const raw = this.text.slice(start, this.pos);
    if (raw === "true") return true;
    if (raw === "false") return false;
    const n = parseNumber(raw);
    if (n !== undefined) return n;
    if (/^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?$/.test(raw) || /^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)) return raw;
    this.fail(raw === "" ? "Expected a value" : `'${raw.slice(0, 40)}' is not a value`, start);
  }
}


const DEC = /^[+-]?(?:0|[1-9](?:_?[0-9])*)$/;
const HEX = /^0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*$/;
const OCT = /^0o[0-7](?:_?[0-7])*$/;
const BIN = /^0b[01](?:_?[01])*$/;
const FLOAT = /^[+-]?(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*)?(?:[eE][+-]?[0-9](?:_?[0-9])*)?$/;

function parseNumber(raw: string): number | undefined {
  if (raw === "inf" || raw === "+inf") return Infinity;
  if (raw === "-inf") return -Infinity;
  if (raw === "nan" || raw === "+nan" || raw === "-nan") return NaN;
  const clean = raw.replace(/_/g, "");
  if (DEC.test(raw)) return Number(clean);
  if (HEX.test(raw)) return parseInt(clean.slice(2), 16);
  if (OCT.test(raw)) return parseInt(clean.slice(2), 8);
  if (BIN.test(raw)) return parseInt(clean.slice(2), 2);
  if (FLOAT.test(raw) && /[.eE]/.test(raw)) return Number(clean);
  return undefined;
}

/**
 * Parse a TOML document into plain objects, arrays and scalars.
 *
 * @throws {TomlSubsetError} when the document is not valid TOML or exceeds a bound
 */
export function parseTomlSubset(text: string): Record<string, unknown> {
  try {
    return new Parser(text).parse();
  } catch (err) {
    if (err instanceof TomlSubsetError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new TomlSubsetError(`could not be parsed (${message})`, 1, 1);
  }
}
