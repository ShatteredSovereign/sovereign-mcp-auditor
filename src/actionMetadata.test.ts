import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

// GitHub Marketplace refuses to publish an action whose top-level description
// in action.yml is 125 characters or longer ("Description must be less than 125
// characters."). v0.3.0 of this action was rejected for that reason, so this
// test keeps the description under the limit for every future release.
const MARKETPLACE_DESCRIPTION_LIMIT = 125;
const root = path.resolve(__dirname, "..");

/**
 * Reads the top-level description of a YAML mapping without a YAML parser.
 * Supports plain, single-quoted, double-quoted and block (|, >) scalars.
 * Throws when there is no top-level description, so a renamed or removed key fails loudly.
 */
export function topLevelDescription(yaml: string): string {
  const lines = yaml.replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^description\s*:/.test(line));
  if (start < 0) throw new Error("no top-level description in action.yml");
  const rest = lines[start]!.replace(/^description\s*:/, "").trim();
  const block = /^([|>])[+-]?\d*$/.exec(rest);
  if (block || rest === "") {
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (line.trim() !== "" && !/^\s/.test(line)) break;
      body.push(line.trim());
    }
    const folded = block?.[1] === ">" || rest === "";
    return (folded ? body.join(" ") : body.join("\n")).trim();
  }
  if (rest.startsWith('"')) {
    const end = closingQuote(rest, '"');
    return JSON.parse(rest.slice(0, end + 1)) as string;
  }
  if (rest.startsWith("'")) {
    const end = closingQuote(rest, "'");
    return rest.slice(1, end).replace(/''/g, "'");
  }
  return rest.replace(/\s+#.*$/, "").trim();
}

function closingQuote(text: string, quote: '"' | "'"): number {
  for (let i = 1; i < text.length; i++) {
    if (quote === '"' && text[i] === "\\") { i++; continue; }
    if (text[i] === quote) {
      if (quote === "'" && text[i + 1] === "'") { i++; continue; }
      return i;
    }
  }
  throw new Error("unterminated quoted description");
}

describe("action.yml Marketplace metadata", () => {
  const description = topLevelDescription(readFileSync(path.join(root, "action.yml"), "utf8"));

  it("has a non-empty top-level description", () => {
    expect(description.length).toBeGreaterThan(0);
  });

  it(`keeps the description under ${String(MARKETPLACE_DESCRIPTION_LIMIT)} characters`, () => {
    expect(description.length).toBeLessThan(MARKETPLACE_DESCRIPTION_LIMIT);
  });

  it("is a single line, as Marketplace listing text", () => {
    expect(description).not.toMatch(/\n/);
  });
});

describe("topLevelDescription", () => {
  it.each([
    ["description: Plain text here\nname: x\n", "Plain text here"],
    ['name: x\ndescription: "Quoted: with colon"\n', "Quoted: with colon"],
    ["description: 'It''s quoted'\n", "It's quoted"],
    ['description: "Escaped \\"quote\\" inside"\n', 'Escaped "quote" inside'],
    ["description: Plain # trailing comment\n", "Plain"],
    ["description: >-\n  First line\n  second line\nname: x\n", "First line second line"],
    ["description: |\n  First line\n  second line\n", "First line\nsecond line"],
    ["inputs:\n  path:\n    description: nested only\n", null],
  ])("reads %j", (yaml, expected) => {
    if (expected === null) expect(() => topLevelDescription(yaml)).toThrow(/no top-level description/);
    else expect(topLevelDescription(yaml)).toBe(expected);
  });
});
