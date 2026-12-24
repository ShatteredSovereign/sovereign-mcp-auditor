/**
 * @file tomlSubset.ts
 * @description Read TOML config files (Grok Build's `config.toml`, whose MCP
 * servers sit under `[mcp_servers.<name>]`) without a TOML dependency.
 */

import { setOwn } from "./jsonc";
import { TomlCursor, TomlSubsetError } from "./tomlScalars";

export { TomlSubsetError };

/** Longest input read. Protects callers that parse text directly. */
export const MAX_TOML_CHARS = 64 * 1024 * 1024;

/** Deepest nesting of arrays, inline tables and dotted keys. */
export const MAX_TOML_DEPTH = 100;

type TableKind = "explicit" | "implicit" | "dotted" | "array";

class Table {
  readonly values: Record<string, unknown> = {};
  readonly children = new Map<string, Table>();
  readonly arrays = new Map<string, Table[]>();
  constructor(public kind: TableKind) {}
}

const BARE_KEY = /[A-Za-z0-9_-]/;

class Parser {
  private readonly cur: TomlCursor;
  private depth = 0;
  private readonly root = new Table("explicit");
  private current = this.root;

  constructor(text: string) {
    this.cur = new TomlCursor(text);
  }

  parse(): Record<string, unknown> {
    if (this.cur.text.length > MAX_TOML_CHARS) throw new TomlSubsetError(`The file is longer than ${MAX_TOML_CHARS} characters`, 1, 1);
    if (this.cur.text.charCodeAt(0) === 0xfeff) this.cur.pos = 1;
    while (this.cur.pos < this.cur.text.length) {
      this.cur.skipSpaceAndNewlines();
      if (this.cur.pos >= this.cur.text.length) break;
      this.parseStatement();
    }
    return this.plain(this.root);
  }

  private parseStatement(): void {
    const ch = this.cur.peek();
    if (ch === "#") {
      this.cur.skipComment();
      return;
    }
    if (ch === "[") this.parseHeader();
    else this.parseKeyValue(this.current);
    this.cur.endOfStatement();
  }

  private plain(table: Table): Record<string, unknown> {
    const out = table.values;
    for (const [key, child] of table.children) if (!Object.prototype.hasOwnProperty.call(out, key)) setOwn(out, key, this.plain(child));
    for (const [key, list] of table.arrays) if (!Object.prototype.hasOwnProperty.call(out, key)) setOwn(out, key, list.map((t) => this.plain(t)));
    return out;
  }

  private parseKeyPart(): string {
    const ch = this.cur.peek();
    if (ch === '"') return this.cur.parseBasicString(false);
    if (ch === "'") return this.cur.parseLiteralString(false);
    const start = this.cur.pos;
    while (BARE_KEY.test(this.cur.peek()) && this.cur.pos < this.cur.text.length) this.cur.pos++;
    if (this.cur.pos === start) this.cur.fail("Expected a key");
    return this.cur.text.slice(start, this.cur.pos);
  }

  private parseKey(): string[] {
    const parts = [this.parseKeyPart()];
    for (;;) {
      this.cur.skipSpace();
      if (this.cur.peek() !== ".") return parts;
      this.cur.pos++;
      this.cur.skipSpace();
      parts.push(this.parseKeyPart());
      if (parts.length > MAX_TOML_DEPTH) this.cur.fail(`Keys are nested deeper than ${MAX_TOML_DEPTH} levels`);
    }
  }

  private parseHeader(): void {
    const array = this.cur.peek(1) === "[";
    this.cur.pos += array ? 2 : 1;
    this.cur.skipSpace();
    const parts = this.parseKey();
    this.cur.skipSpace();
    const close = array ? "]]" : "]";
    if (!this.cur.text.startsWith(close, this.cur.pos)) this.cur.fail(`Expected '${close}' to close the table header`);
    this.cur.pos += close.length;
    this.current = array ? this.openArrayTable(parts) : this.openTable(parts);
  }

  private descendStep(table: Table, key: string, forHeader: boolean): Table {
    const list = table.arrays.get(key);
    if (list) return list[list.length - 1] as Table;
    if (Object.prototype.hasOwnProperty.call(table.values, key)) this.cur.fail(`'${key}' is already a value, not a table`);
    let child = table.children.get(key);
    if (!child) {
      child = new Table("implicit");
      table.children.set(key, child);
      return child;
    }
    if (child.kind === "dotted" && forHeader) {
      child.kind = "explicit";
      return child;
    }
    if (child.kind === "dotted" || child.kind === "array") this.cur.fail(`'${key}' cannot be extended here`);
    return child;
  }

  private descend(parts: readonly string[], forHeader: boolean): Table {
    let table = this.root;
    for (let i = 0; i < parts.length - 1; i++) {
      table = this.descendStep(table, parts[i] as string, forHeader);
    }
    return table;
  }

  private openTable(parts: readonly string[]): Table {
    const parent = this.descend(parts, true);
    const key = parts[parts.length - 1] as string;
    if (parent.arrays.has(key)) this.cur.fail(`'${key}' is an array of tables`);
    if (Object.prototype.hasOwnProperty.call(parent.values, key)) this.cur.fail(`'${key}' is already a value, not a table`);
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
    this.cur.fail(`Table '${parts.join(".")}' is defined more than once`);
  }

  private openArrayTable(parts: readonly string[]): Table {
    const parent = this.descend(parts, true);
    const key = parts[parts.length - 1] as string;
    if (parent.children.has(key) || Object.prototype.hasOwnProperty.call(parent.values, key)) this.cur.fail(`'${key}' is not an array of tables`);
    const list = parent.arrays.get(key) ?? [];
    parent.arrays.set(key, list);
    const created = new Table("array");
    list.push(created);
    return created;
  }

  private descendDottedStep(target: Table, key: string): Table {
    if (target.arrays.has(key)) this.cur.fail(`'${key}' is an array of tables`);
    if (Object.prototype.hasOwnProperty.call(target.values, key)) this.cur.fail(`'${key}' is already a value, not a table`);
    let child = target.children.get(key);
    if (!child) {
      child = new Table("dotted");
      target.children.set(key, child);
    } else if (child.kind !== "dotted") {
      this.cur.fail(`'${key}' cannot be extended with a dotted key`);
    }
    return child;
  }

  private parseKeyValue(table: Table): void {
    const parts = this.parseKey();
    this.cur.skipSpace();
    if (this.cur.peek() !== "=") this.cur.fail("Expected '=' after the key");
    this.cur.pos++;
    this.cur.skipSpace();
    let target = table;
    for (let i = 0; i < parts.length - 1; i++) target = this.descendDottedStep(target, parts[i] as string);
    const key = parts[parts.length - 1] as string;
    if (target.children.has(key) || target.arrays.has(key) || Object.prototype.hasOwnProperty.call(target.values, key)) {
      this.cur.fail(`'${key}' is defined more than once`);
    }
    setOwn(target.values, key, this.parseValue());
  }

  private enter(): void {
    if (++this.depth > MAX_TOML_DEPTH) this.cur.fail(`Values are nested deeper than ${MAX_TOML_DEPTH} levels`);
  }

  private parseValue(): unknown {
    const ch = this.cur.peek();
    if (ch === '"') return this.cur.parseBasicString(this.cur.text.startsWith('"""', this.cur.pos));
    if (ch === "'") return this.cur.parseLiteralString(this.cur.text.startsWith("'''", this.cur.pos));
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseInlineTable();
    return this.cur.parseBareValue();
  }

  private parseArray(): unknown[] {
    this.enter();
    this.cur.pos++;
    const items: unknown[] = [];
    for (;;) {
      this.cur.skipSpaceAndNewlines();
      if (this.cur.peek() === "]") {
        this.cur.pos++;
        this.depth--;
        return items;
      }
      if (this.cur.pos >= this.cur.text.length) this.cur.fail("Unclosed array");
      items.push(this.parseValue());
      this.cur.skipSpaceAndNewlines();
      if (this.cur.peek() === ",") this.cur.pos++;
      else if (this.cur.peek() !== "]") this.cur.fail("Expected ',' or ']' in the array");
    }
  }

  private stepInlineComma(): void {
    this.cur.skipSpace();
    if (this.cur.peek() === ",") {
      this.cur.pos++;
      this.cur.skipSpace();
      if (this.cur.peek() === "}") this.cur.fail("An inline table cannot end with a comma");
      return;
    }
    if (this.cur.peek() !== "}") this.cur.fail("Expected ',' or '}' in the inline table");
  }

  private parseInlineTable(): Record<string, unknown> {
    this.enter();
    this.cur.pos++;
    const table = new Table("dotted");
    for (;;) {
      this.cur.skipSpace();
      if (this.cur.peek() === "}") break;
      if (this.cur.pos >= this.cur.text.length || this.cur.isNewline()) this.cur.fail("Unclosed inline table");
      this.parseKeyValue(table);
      this.stepInlineComma();
    }
    this.cur.pos++;
    this.depth--;
    return this.plain(table);
  }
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
