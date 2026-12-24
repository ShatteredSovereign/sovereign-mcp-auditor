/**
 * @file yamlSubset.ts
 * @description Read the plain subset of YAML that Hermes Agent's
 * `config.yaml` uses for `mcp_servers`, without a YAML dependency. Read-only.
 */

import { MAX_NESTING, setOwn } from "./jsonc";
import {
  decodeQuoted,
  isSequenceItem,
  keyColon,
  quotedEnd,
  resolvePlain,
  SectionError,
  toLines,
  UnreadableSection,
  YamlSubsetError,
  type YamlLine,
} from "./yamlScalars";

export { UnreadableSection, YamlSubsetError };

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

  private readNested(opener: string): unknown {
    if (++this.depth > MAX_NESTING) throw new SectionError(`Nested more than ${MAX_NESTING} levels deep`, this.line);
    const value = opener === "[" ? this.readSequence() : this.readMapping();
    this.depth--;
    return value;
  }

  private readQuoted(): string {
    const end = quotedEnd(this.text, this.pos);
    if (end === -1) throw new SectionError("A quoted value continues over several lines", this.line);
    const raw = this.text.slice(this.pos, end + 1);
    this.pos = end + 1;
    return decodeQuoted(raw, this.line);
  }

  private readPlainFlow(): unknown {
    const start = this.pos;
    while (this.pos < this.text.length && !",[]{}".includes(this.text.charAt(this.pos)) && !this.atColon()) this.pos++;
    return resolvePlain(this.text.slice(start, this.pos).trim());
  }

  private readValue(): unknown {
    this.skipSpace();
    const ch = this.text[this.pos];
    if (ch === "[" || ch === "{") return this.readNested(ch);
    if (ch === '"' || ch === "'") return this.readQuoted();
    if (ch !== undefined && "&*!|>".includes(ch)) throw new SectionError(`'${ch}' (anchors, aliases, tags, block scalars) is not read`, this.line);
    return this.readPlainFlow();
  }

  private atColon(): boolean {
    return this.text[this.pos] === ":" && (this.text[this.pos + 1] === " " || ",]}".includes(this.text[this.pos + 1] ?? ","));
  }

  private readSequence(): unknown[] {
    this.pos++;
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
    this.pos++;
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

class BlockReader {
  private pos = 0;
  private depth = 0;

  constructor(private readonly lines: YamlLine[]) {}

  readSection(): Record<string, unknown> {
    const value = this.readMapping(0);
    const trailing = this.lines[this.pos];
    if (trailing !== undefined) throw new SectionError("Unexpected indentation", trailing.line);
    return value;
  }

  private current(): YamlLine {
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

  private childOf(indent: number, allowSequenceAtSameIndent: boolean): unknown {
    const next = this.lines[this.pos];
    if (next && next.indent > indent) return this.readNode(next.indent);
    if (next && allowSequenceAtSameIndent && next.indent === indent && isSequenceItem(next.content)) return this.readSequence(indent);
    return null;
  }

  private noContinuation(indent: number): void {
    const next = this.lines[this.pos];
    if (next && next.indent > indent) throw new SectionError("A value that continues over several lines is not read", next.line);
  }

  private hasMappingEntry(indent: number): boolean {
    const next = this.lines[this.pos];
    return next !== undefined && next.indent === indent && !isSequenceItem(next.content);
  }

  private readMappingEntry(indent: number): [string, unknown] {
    const { content, line } = this.current();
    const colon = keyColon(content);
    if (colon === -1) throw new SectionError(content.startsWith("? ") ? "Complex keys are not read" : "Expected 'key: value'", line);
    const key = readKey(content.slice(0, colon), line);
    const rest = content.slice(colon + 1).trim();
    this.pos++;
    if (rest === "") return [key, this.childOf(indent, true)];
    const value = readInline(rest, line, this.depth);
    this.noContinuation(indent);
    return [key, value];
  }

  private readMapping(indent: number): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    while (this.hasMappingEntry(indent)) {
      const [key, value] = this.readMappingEntry(indent);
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
        const offset = indent + (content.length - rest.length);
        this.lines[this.pos] = { indent: offset, content: rest, line, tab };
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

function assertAllowedInlineStart(first: string | undefined, line: number): void {
  if (first === "&" || first === "*" || first === "!") throw new SectionError("Anchors, aliases and tags are not read", line);
  if (first === "|" || first === ">") throw new SectionError("Block scalars ('|', '>') are not read", line);
  if (first === "@" || first === "`") throw new SectionError(`'${first}' cannot start a value`, line);
}

function readQuotedInline(rest: string, line: number): string {
  const end = quotedEnd(rest, 0);
  if (end === -1) throw new SectionError("A quoted value that continues over several lines is not read", line);
  if (rest.slice(end + 1).trim() !== "") throw new SectionError("Unexpected text after a quoted value", line);
  return decodeQuoted(rest.slice(0, end + 1), line);
}

function readInline(rest: string, line: number, depth: number): unknown {
  const first = rest[0];
  assertAllowedInlineStart(first, line);
  if (first === "[" || first === "{") return new FlowReader(rest, line, depth).readAll();
  if (first === '"' || first === "'") return readQuotedInline(rest, line);
  if (keyColon(rest) !== -1) throw new SectionError("A mapping value cannot start on the same line as its key", line);
  return resolvePlain(rest);
}

function findSectionEnd(lines: readonly YamlLine[], start: number): number {
  let end = start + 1;
  while (end < lines.length && ((lines[end]?.indent ?? 0) > 0 || isSequenceItem(lines[end]?.content ?? ""))) end++;
  return end;
}

function readTopLevelKey(head: YamlLine): string {
  if (head.indent !== 0) throw new YamlSubsetError("Expected a top-level 'key:' line", head.line);
  const colon = keyColon(head.content);
  if (colon === -1 || isSequenceItem(head.content)) throw new YamlSubsetError("The top level is not a mapping of 'key:' lines", head.line);
  try {
    return readKey(head.content.slice(0, colon), head.line);
  } catch (err) {
    throw new YamlSubsetError(err instanceof Error ? err.message : String(err), head.line);
  }
}

function parseTopSection(section: YamlLine[], key: string): unknown {
  try {
    return new BlockReader(section).readSection()[key];
  } catch (err) {
    if (!(err instanceof SectionError)) throw err;
    return new UnreadableSection(err.message);
  }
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
  for (let start = 0; start < lines.length; ) {
    const head = lines[start];
    if (!head) break;
    const end = findSectionEnd(lines, start);
    const key = readTopLevelKey(head);
    setOwn(result, key, parseTopSection(lines.slice(start, end), key));
    start = end;
  }
  return result;
}
