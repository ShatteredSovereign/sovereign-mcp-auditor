/**
 * @file jsonc.ts
 * @description Read and edit JSON with comments (JSONC), the format of VS Code
 * `settings.json` and `mcp.json`, without losing the comments.
 *
 * - {@link parseJsoncTree} accepts `//` and `/* *\/` comments, trailing commas
 *   and a leading byte-order mark, and records where every value sits in the
 *   text.
 * - {@link applyEdits} replaces values at given paths and leaves every other
 *   byte of the file as it was, comments and formatting included.
 *
 * No dependencies: the extension ships only Node built-ins.
 */

/** A parsed value with its position in the source text. */
export interface JsoncNode {
  readonly type: "object" | "array" | "string" | "number" | "boolean" | "null";
  /** Offset of the value's first character. */
  readonly offset: number;
  /** Length of the value's text. */
  readonly length: number;
  /** The decoded value of a string, number, boolean or null. */
  readonly value?: unknown;
  /** Members of an object, in source order (a repeated key appears twice; the last one wins). */
  readonly properties?: readonly JsoncProperty[];
  /** Elements of an array. */
  readonly items?: readonly JsoncNode[];
}

/** One member of an object. */
export interface JsoncProperty {
  readonly key: string;
  readonly value: JsoncNode;
}

/** A syntax error, with a 1-based line and column. */
export class JsoncError extends Error {
  constructor(
    message: string,
    readonly line: number,
    readonly column: number
  ) {
    super(`${message} at line ${line}, column ${column}`);
    this.name = "JsoncError";
  }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/**
 * Objects and arrays nested deeper than this are a syntax error. Real config
 * files nest a handful of levels; a file built to nest thousands deep would
 * otherwise overflow the stack of this recursive parser.
 */
export const MAX_NESTING = 1000;

class Parser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly text: string) {}

  parseDocument(): JsoncNode {
    if (this.text.charCodeAt(0) === 0xfeff) this.pos = 1;
    this.skipTrivia();
    const node = this.parseValue();
    this.skipTrivia();
    if (this.pos < this.text.length) this.fail("Unexpected content after the value");
    return node;
  }

  private fail(message: string, at = this.pos): never {
    const before = this.text.slice(0, at);
    const line = before.split("\n").length;
    const column = at - (before.lastIndexOf("\n") + 1) + 1;
    throw new JsoncError(message, line, column);
  }

  private skipComment(): boolean {
    const next = this.text[this.pos + 1];
    if (next === "/") {
      const end = this.text.indexOf("\n", this.pos);
      this.pos = end === -1 ? this.text.length : end;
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
      const ch = this.text[this.pos];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        this.pos++;
      } else if (ch === "/" && this.skipComment()) {
        // advanced past comment
      } else {
        return;
      }
    }
  }

  private parseLiteral(): JsoncNode | null {
    for (const [word, value] of [["true", true], ["false", false], ["null", null]] as const) {
      if (!this.text.startsWith(word, this.pos)) continue;
      const offset = this.pos;
      this.pos += word.length;
      return { type: value === null ? "null" : "boolean", offset, length: word.length, value };
    }
    return null;
  }

  private parseValue(): JsoncNode {
    const ch = this.text[this.pos];
    if (ch === undefined) return this.fail("Unexpected end of file");
    if (ch === "{" || ch === "[") return this.parseNested(ch);
    if (ch === '"') return this.parseString();
    if (/[-0-9]/.test(ch)) return this.parseNumber();
    return this.parseLiteral() ?? this.fail(`Unexpected character '${ch}'`);
  }

  private parseString(): JsoncNode {
    const offset = this.pos;
    let i = this.pos + 1;
    while (i < this.text.length) {
      const ch = this.text[i];
      if (ch === "\\") {
        i += 2;
      } else if (ch === '"') {
        break;
      } else if (ch === "\n") {
        this.fail("Unterminated string", offset);
      } else {
        i++;
      }
    }
    if (i >= this.text.length) this.fail("Unterminated string", offset);
    const raw = this.text.slice(offset, i + 1);
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      this.fail("Invalid string escape", offset);
    }
    this.pos = i + 1;
    return { type: "string", offset, length: raw.length, value };
  }

  private parseNumber(): JsoncNode {
    NUMBER.lastIndex = this.pos;
    const match = NUMBER.exec(this.text);
    if (!match) this.fail("Invalid number");
    const offset = this.pos;
    this.pos += match[0].length;
    return { type: "number", offset, length: match[0].length, value: Number(match[0]) };
  }

  private parseNested(open: "{" | "["): JsoncNode {
    if (++this.depth > MAX_NESTING) this.fail(`Nested more than ${MAX_NESTING} levels deep`);
    const node = open === "{" ? this.parseObject() : this.parseArray();
    this.depth--;
    return node;
  }

  private parseObject(): JsoncNode {
    const offset = this.pos;
    this.pos++; // {
    const properties: JsoncProperty[] = [];
    this.skipTrivia();
    while (this.text[this.pos] !== "}") {
      if (this.text[this.pos] !== '"') this.fail("Expected a property name in double quotes");
      const key = this.parseString().value as string;
      this.skipTrivia();
      if (this.text[this.pos] !== ":") this.fail("Expected ':'");
      this.pos++;
      this.skipTrivia();
      properties.push({ key, value: this.parseValue() });
      this.skipTrivia();
      if (this.text[this.pos] === ",") {
        this.pos++;
        this.skipTrivia(); // a trailing comma before } is allowed
      } else if (this.text[this.pos] !== "}") {
        this.fail("Expected ',' or '}'");
      }
    }
    this.pos++; // }
    return { type: "object", offset, length: this.pos - offset, properties };
  }

  private parseArray(): JsoncNode {
    const offset = this.pos;
    this.pos++; // [
    const items: JsoncNode[] = [];
    this.skipTrivia();
    while (this.text[this.pos] !== "]") {
      items.push(this.parseValue());
      this.skipTrivia();
      if (this.text[this.pos] === ",") {
        this.pos++;
        this.skipTrivia(); // a trailing comma before ] is allowed
      } else if (this.text[this.pos] !== "]") {
        this.fail("Expected ',' or ']'");
      }
    }
    this.pos++; // ]
    return { type: "array", offset, length: this.pos - offset, items };
  }
}

/**
 * Parse JSONC text into a tree that keeps source positions.
 *
 * @throws {JsoncError} on a syntax error
 */
export function parseJsoncTree(text: string): JsoncNode {
  return new Parser(text).parseDocument();
}

/**
 * The plain JavaScript value of a node. A repeated object key keeps its last
 * value, as `JSON.parse` does. A `"__proto__"` key becomes an ordinary own
 * property, as with `JSON.parse`, so a server named `__proto__` cannot hide
 * from `Object.entries` (plain assignment would set the prototype instead).
 */
export function nodeValue(node: JsoncNode): unknown {
  if (node.type === "object") {
    const result: Record<string, unknown> = {};
    for (const property of node.properties ?? []) setOwn(result, property.key, nodeValue(property.value));
    return result;
  }
  if (node.type === "array") return (node.items ?? []).map(nodeValue);
  return node.value;
}

/** Plain JSON object map. */
export interface JsonObject {
  [key: string]: unknown;
}

/** Set `key` on `target` as an own, enumerable property, even for `"__proto__"`. */
export function setOwn(target: JsonObject, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Parse JSONC text into a plain value.
 *
 * @throws {JsoncError} on a syntax error
 */
export function parseJsonc(text: string): unknown {
  return nodeValue(parseJsoncTree(text));
}

/** Find the node at `path` (object keys only). A repeated key resolves to its last occurrence. */
export function findNode(root: JsoncNode, path: readonly string[]): JsoncNode | undefined {
  let node: JsoncNode | undefined = root;
  for (const key of path) {
    if (!node || node.type !== "object") return undefined;
    const matches: readonly JsoncProperty[] = (node.properties ?? []).filter((p) => p.key === key);
    node = matches[matches.length - 1]?.value;
  }
  return node;
}

/** Replace the value at `path` with `value`. */
export interface JsoncEdit {
  readonly path: readonly string[];
  readonly value: unknown;
}

/** The indentation unit the file uses: a tab, or the smallest run of leading spaces. Defaults to two spaces. */
function detectIndentUnit(text: string): string {
  const leads = text
    .split("\n")
    .map((line) => /^[ \t]+(?=\S)/.exec(line)?.[0])
    .filter((lead): lead is string => Boolean(lead));
  if (leads.some((lead) => lead.startsWith("\t"))) return "\t";
  const smallest = leads.reduce((min, lead) => (min === 0 || lead.length < min ? lead.length : min), 0);
  return " ".repeat(smallest > 0 ? smallest : 2);
}

/**
 * Replace the values at the given paths and leave everything else, including
 * comments, untouched. A replaced value is written as indented JSON, aligned
 * with the line it starts on; comments inside a replaced value are not kept.
 *
 * @throws {JsoncError} if `text` does not parse
 * @throws {Error} if a path does not exist in the document
 */
export function applyEdits(text: string, edits: readonly JsoncEdit[]): string {
  const root = parseJsoncTree(text);
  const unit = detectIndentUnit(text);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";

  const located = edits.map((edit) => {
    const node = findNode(root, edit.path);
    if (!node) throw new Error(`No value at ${JSON.stringify(edit.path)}`);
    const lineStart = text.lastIndexOf("\n", node.offset - 1) + 1;
    const baseIndent = /^[ \t]*/.exec(text.slice(lineStart, node.offset))?.[0] ?? "";
    const json = JSON.stringify(edit.value, null, unit).split("\n").join(eol + baseIndent);
    return { offset: node.offset, length: node.length, json };
  });

  // Apply from the end so earlier offsets stay valid.
  let result = text;
  for (const edit of located.sort((a, b) => b.offset - a.offset)) {
    result = result.slice(0, edit.offset) + edit.json + result.slice(edit.offset + edit.length);
  }
  return result;
}
