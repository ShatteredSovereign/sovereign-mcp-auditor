/**
 * @file yamlSubset.ts
 * @description Read the plain subset of YAML that Hermes Agent's
 * `config.yaml` uses for `mcp_servers`, without a YAML dependency. Read-only.
 *
 * Read: block mappings and sequences (including `- key: value` items), plain,
 * single- and double-quoted scalars on one line, one-line flow collections
 * (`[a, "b"]`, `{k: v}`), `#` comments, a leading `---`, and YAML 1.1 scalar
 * types as PyYAML resolves them (`yes`/`no`/`on`/`off` are booleans, `~` is null).
 *
 * Not read, by design: anchors and aliases (`&a`, `*a`, `<<:` merges), tags
 * (`!!str`), block scalars (`|`, `>`), values that continue over several
 * lines, complex keys (`?`) and tab indentation. Guessing at those could make
 * the auditor see different servers from the ones Hermes starts, so a
 * top-level section that uses them becomes an {@link UnreadableSection}
 * instead of a value. Each top-level section is read on its own, so a block
 * scalar in, say, a system prompt section does not stop `mcp_servers` from
 * being read.
 *
 * Hostile-input contract: nesting deeper than {@link MAX_NESTING} is
 * unreadable (no stack overflow), `__proto__` keys are ordinary own
 * properties, and the work is linear in the number of lines.
 */

import { MAX_NESTING, setOwn } from "./jsonc";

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
class SectionError extends Error {
  constructor(message: string, line: number) {
    super(`${message} at line ${line}`);
  }
}

interface Line {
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

/** `line` without a trailing comment. `#` starts a comment at the start or after white space, outside quotes. */
function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = null;
    } else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
      return line.slice(0, i);
    } else if ((ch === '"' || ch === "'") && (i === 0 || /[\s[{,:-]/.test(line.charAt(i - 1)))) {
      quote = ch;
    }
  }
  return line;
}

/** Content lines of the document, comments and blank lines dropped. */
function toLines(text: string): Line[] {
  const raw = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r\n|\r|\n/);
  const lines: Line[] = [];
  let seenContent = false;
  for (let i = 0; i < raw.length; i++) {
    const content = stripComment(raw[i] ?? "").trimEnd();
    const body = content.trimStart();
    if (body === "") continue;
    const lead = content.slice(0, content.length - body.length);
    const indent = lead.length;
    if (indent === 0 && (body === "---" || body.startsWith("--- ") || body === "...")) {
      if (seenContent) throw new YamlSubsetError("More than one YAML document", i + 1);
      continue;
    }
    if (indent === 0 && body.startsWith("%") && !seenContent) continue; // a %YAML directive
    seenContent = true;
    lines.push({ indent, content: body, line: i + 1, tab: lead.includes("\t") });
  }
  return lines;
}

function isSequenceItem(content: string): boolean {
  return content === "-" || content.startsWith("- ");
}

/** Where a block mapping key ends: the index of its `:`, or -1 when `content` is not `key: value`. */
function keyColon(content: string): number {
  if (content.startsWith('"') || content.startsWith("'")) {
    const end = quotedEnd(content, 0);
    return end !== -1 && content[end + 1] === ":" && (end + 2 === content.length || content[end + 2] === " ") ? end + 1 : -1;
  }
  if (/^[[{]/.test(content)) return -1;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === ":" && (i + 1 === content.length || content[i + 1] === " ")) return i;
  }
  return -1;
}

/** Index of the quote that closes the quoted scalar opening at `start`, or -1 when it is not closed on this line. */
function quotedEnd(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (quote === '"' && text[i] === "\\") i++;
    else if (text[i] === quote) {
      if (quote === "'" && text[i + 1] === "'") i++;
      else return i;
    }
  }
  return -1;
}

function decodeQuoted(raw: string, line: number): string {
  const body = raw.slice(1, -1);
  if (raw[0] === "'") return body.replace(/''/g, "'");
  let out = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "\\") {
      out += body[i];
      continue;
    }
    const code = body.charAt(++i);
    const length = HEX_ESCAPE_LENGTH[code];
    if (length) {
      const hex = body.slice(i + 1, i + 1 + length);
      if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) throw new SectionError("Invalid escape", line);
      out += String.fromCodePoint(parseInt(hex, 16));
      i += length;
    } else if (code in DOUBLE_ESCAPES) {
      out += DOUBLE_ESCAPES[code];
    } else {
      throw new SectionError(`Invalid escape '\\${code ?? ""}'`, line);
    }
  }
  return out;
}

/** A plain scalar's value, typed as PyYAML's YAML 1.1 resolver types it. */
function resolvePlain(text: string): unknown {
  if (NULLS.has(text)) return null;
  if (text in BOOLEANS) return BOOLEANS[text];
  const digits = text.replace(/_/g, "");
  if (INT.test(text)) return Number(digits);
  if (HEX_INT.test(text)) return (digits.startsWith("-") ? -1 : 1) * parseInt(digits.replace(/^[-+]?0x/, ""), 16);
  if (BIN_INT.test(text)) return (digits.startsWith("-") ? -1 : 1) * parseInt(digits.replace(/^[-+]?0b/, ""), 2);
  if (OCT_INT.test(text)) return (digits.startsWith("-") ? -1 : 1) * parseInt(digits.replace(/^[-+]?0/, ""), 8);
  if (FLOAT.test(text) && /\d/.test(text)) return Number(digits);
  const special = text.toLowerCase();
  if (/^[-+]?\.inf$/.test(special)) return special.startsWith("-") ? -Infinity : Infinity;
  if (special === ".nan") return NaN;
  return text;
}

/** Reads one-line flow collections: `[a, "b", {k: v}]`. */
class FlowReader {
  private pos = 0;

  constructor(private readonly text: string, private readonly line: number, private depth: number) {}

  readAll(): unknown {
    const value = this.readValue();
    this.skipSpace();
    if (this.pos < this.text.length) throw new SectionError("Unexpected text after a flow collection", this.line);
    return value;
  }

  private skipSpace(): void {
    while (this.text[this.pos] === " ") this.pos++;
  }

  private readValue(): unknown {
    this.skipSpace();
    const ch = this.text[this.pos];
    if (ch === "[" || ch === "{") {
      if (++this.depth > MAX_NESTING) throw new SectionError(`Nested more than ${MAX_NESTING} levels deep`, this.line);
      const value = ch === "[" ? this.readSequence() : this.readMapping();
      this.depth--;
      return value;
    }
    if (ch === '"' || ch === "'") {
      const end = quotedEnd(this.text, this.pos);
      if (end === -1) throw new SectionError("A quoted value continues over several lines", this.line);
      const raw = this.text.slice(this.pos, end + 1);
      this.pos = end + 1;
      return decodeQuoted(raw, this.line);
    }
    if (ch !== undefined && "&*!|>".includes(ch)) throw new SectionError(`'${ch}' (anchors, aliases, tags, block scalars) is not read`, this.line);
    const start = this.pos;
    while (this.pos < this.text.length && !",[]{}".includes(this.text.charAt(this.pos)) && !this.atColon()) this.pos++;
    return resolvePlain(this.text.slice(start, this.pos).trim());
  }

  private atColon(): boolean {
    return this.text[this.pos] === ":" && (this.text[this.pos + 1] === " " || ",]}".includes(this.text[this.pos + 1] ?? ","));
  }

  private readSequence(): unknown[] {
    this.pos++; // [
    const items: unknown[] = [];
    for (this.skipSpace(); this.text[this.pos] !== "]"; this.skipSpace()) {
      items.push(this.readValue());
      this.skipSpace();
      if (this.atColon()) throw new SectionError("Pairs inside a flow sequence are not read", this.line);
      this.separator("]");
    }
    this.pos++;
    return items;
  }

  private readMapping(): Record<string, unknown> {
    this.pos++; // {
    const result: Record<string, unknown> = {};
    for (this.skipSpace(); this.text[this.pos] !== "}"; this.skipSpace()) {
      const key = this.readValue();
      this.skipSpace();
      let value: unknown = null;
      if (this.atColon()) {
        this.pos++;
        value = this.readValue();
      }
      setOwn(result, String(key), value);
      this.separator("}");
    }
    this.pos++;
    return result;
  }

  private separator(close: string): void {
    this.skipSpace();
    if (this.text[this.pos] === ",") this.pos++;
    else if (this.text[this.pos] !== close) {
      throw new SectionError(this.pos >= this.text.length ? "A flow collection continues over several lines" : `Expected ',' or '${close}'`, this.line);
    }
  }
}

/** Reads the block structure of one top-level section. */
class BlockReader {
  private pos = 0;
  private depth = 0;

  constructor(private readonly lines: Line[]) {}

  readSection(): Record<string, unknown> {
    const value = this.readMapping(0);
    const trailing = this.lines[this.pos];
    if (trailing !== undefined) throw new SectionError("Unexpected indentation", trailing.line);
    return value;
  }

  private current(): Line {
    const line = this.lines[this.pos];
    if (line === undefined) throw new SectionError("Unexpected end of section", 0);
    if (line.tab) throw new SectionError("Tabs in indentation are not read", line.line);
    return line;
  }

  private readNode(indent: number): unknown {
    if (++this.depth > MAX_NESTING) throw new SectionError(`Nested more than ${MAX_NESTING} levels deep`, this.current().line);
    const value = isSequenceItem(this.current().content) ? this.readSequence(indent) : this.readMapping(indent);
    this.depth--;
    return value;
  }

  /** The block (if any) that is the value of the line just read at `indent`. */
  private childOf(indent: number, allowSequenceAtSameIndent: boolean): unknown {
    const next = this.lines[this.pos];
    if (next && next.indent > indent) return this.readNode(next.indent);
    if (next && allowSequenceAtSameIndent && next.indent === indent && isSequenceItem(next.content)) return this.readSequence(indent);
    return null;
  }

  /** After a one-line value, a more-indented line would continue it over several lines. */
  private noContinuation(indent: number): void {
    const next = this.lines[this.pos];
    if (next && next.indent > indent) throw new SectionError("A value that continues over several lines is not read", next.line);
  }

  private readMapping(indent: number): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    while (this.pos < this.lines.length && this.lines[this.pos]?.indent === indent && !isSequenceItem(this.lines[this.pos]?.content ?? "")) {
      const { content, line } = this.current();
      const colon = keyColon(content);
      if (colon === -1) throw new SectionError(content.startsWith("? ") ? "Complex keys are not read" : "Expected 'key: value'", line);
      const key = readKey(content.slice(0, colon), line);
      const rest = content.slice(colon + 1).trim();
      this.pos++;
      let value: unknown;
      if (rest === "") {
        value = this.childOf(indent, true);
      } else {
        value = readInline(rest, line, this.depth);
        this.noContinuation(indent);
      }
      setOwn(result, key, value);
    }
    return result;
  }

  private readSequence(indent: number): unknown[] {
    const items: unknown[] = [];
    while (this.pos < this.lines.length && this.lines[this.pos]?.indent === indent && isSequenceItem(this.lines[this.pos]?.content ?? "")) {
      const { content, line, tab } = this.current();
      const rest = content.slice(1).trimStart();
      if (rest === "") {
        this.pos++;
        items.push(this.childOf(indent, false));
      } else if (keyColon(rest) !== -1 || isSequenceItem(rest)) {
        // `- key: value`: a mapping (or nested sequence) whose first line starts after the dash.
        const offset = indent + (content.length - rest.length);
        (this.lines as Line[])[this.pos] = { indent: offset, content: rest, line, tab };
        items.push(this.readNode(offset));
      } else {
        this.pos++;
        items.push(readInline(rest, line, this.depth));
        this.noContinuation(indent);
      }
    }
    return items;
  }
}

function readKey(raw: string, line: number): string {
  const key = raw.trim();
  if (key === "<<") throw new SectionError("Merge keys ('<<') are not read", line);
  if (/^[&*!]/.test(key)) throw new SectionError("Anchors, aliases and tags are not read", line);
  if (key.startsWith('"') || key.startsWith("'")) return decodeQuoted(key, line);
  return key;
}

/** A value written on the same line as its key or dash. */
function readInline(rest: string, line: number, depth: number): unknown {
  const first = rest[0];
  if (first === "&" || first === "*" || first === "!") throw new SectionError("Anchors, aliases and tags are not read", line);
  if (first === "|" || first === ">") throw new SectionError("Block scalars ('|', '>') are not read", line);
  if (first === "@" || first === "`") throw new SectionError(`'${first}' cannot start a value`, line);
  if (first === "[" || first === "{") return new FlowReader(rest, line, depth).readAll();
  if (first === '"' || first === "'") {
    const end = quotedEnd(rest, 0);
    if (end === -1) throw new SectionError("A quoted value that continues over several lines is not read", line);
    if (rest.slice(end + 1).trim() !== "") throw new SectionError("Unexpected text after a quoted value", line);
    return decodeQuoted(rest.slice(0, end + 1), line);
  }
  if (keyColon(rest) !== -1) throw new SectionError("A mapping value cannot start on the same line as its key", line);
  return resolvePlain(rest);
}

/**
 * Parse a YAML document whose top level is a mapping. Each top-level key maps
 * to its value, or to an {@link UnreadableSection} when that section uses YAML
 * this reader does not interpret.
 *
 * @throws {YamlSubsetError} when the file as a whole cannot be read
 */
export function parseYamlSubset(text: string): Record<string, unknown> {
  const lines = toLines(text);
  const result: Record<string, unknown> = {};
  let start = 0;
  while (start < lines.length) {
    const head = lines[start];
    if (head === undefined) break;
    if (head.indent !== 0) throw new YamlSubsetError("Expected a top-level 'key:' line", head.line);
    let end = start + 1;
    // A section runs to the next top-level key; `- item` lines at column 0 still belong to it.
    while (end < lines.length && ((lines[end]?.indent ?? 0) > 0 || isSequenceItem(lines[end]?.content ?? ""))) end++;
    const section = lines.slice(start, end);
    const colon = keyColon(head.content);
    if (colon === -1 || isSequenceItem(head.content)) throw new YamlSubsetError("The top level is not a mapping of 'key:' lines", head.line);
    let key: string;
    try {
      key = readKey(head.content.slice(0, colon), head.line);
    } catch (err) {
      throw new YamlSubsetError(err instanceof Error ? err.message : String(err), head.line);
    }
    try {
      const value = new BlockReader(section).readSection();
      setOwn(result, key, value[key]);
    } catch (err) {
      if (!(err instanceof SectionError)) throw err;
      setOwn(result, key, new UnreadableSection(err.message));
    }
    start = end;
  }
  return result;
}
