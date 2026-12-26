/**
 * @file configFormats.ts
 * @description Turn the text of a config file into a plain value, whatever
 * its format: JSONC (VS Code, Grok Build, Claude, Windsurf, Devin), JSON5
 * (OpenClaw), the YAML subset in yamlSubset.ts (Hermes Agent) or the TOML
 * subset in tomlSubset.ts (Grok Build).
 *
 * Callers get a result, never an exception: a syntax error becomes a reason
 * string ready for a "skipped this file" message. Parts of a YAML file that
 * the reader does not interpret come back as values that
 * {@link unreadableReason} recognises.
 */

import { JsoncError, MAX_NESTING, parseJsonc } from "./jsonc";
import { exceedsMaxNesting } from "./jsonNesting";
import { Json5Error, parseJson5 } from "./json5";
import { parseTomlSubset, TomlSubsetError } from "./tomlSubset";
import { parseYamlSubset, UnreadableSection, YamlSubsetError } from "./yamlSubset";

export type ConfigFormat = "jsonc" | "json5" | "yaml" | "toml";

export type ParsedConfig = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string };

/**
 * Most JSONC config files are plain JSON. `JSON.parse` reads those several
 * times faster and in a fraction of the memory of the position-keeping JSONC
 * parser (it matters for a ~/.claude.json of many megabytes), and gives the
 * same value: last repeated key wins, `__proto__` is an own property. Files
 * with comments, trailing commas or a byte-order mark fall back to parseJsonc,
 * which also gives the line and column of a real syntax error.
 */
function parseJsoncFast(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return parseJsonc(text);
  }
  // JSON.parse accepts deeper nesting than the JSONC reader; keep one cap for every config.
  if (exceedsMaxNesting(value, MAX_NESTING)) throw new JsoncError(`Nested more than ${MAX_NESTING} levels deep`, 1, 1);
  return value;
}

const PARSERS: Record<ConfigFormat, { readonly parse: (text: string) => unknown; readonly name: string }> = {
  jsonc: { parse: parseJsoncFast, name: "JSON" },
  json5: { parse: parseJson5, name: "JSON5" },
  yaml: { parse: parseYamlSubset, name: "YAML" },
  toml: { parse: parseTomlSubset, name: "TOML" },
};

/** Parse `text` as `format`. */
export function parseConfigText(text: string, format: ConfigFormat): ParsedConfig {
  const parser = PARSERS[format];
  try {
    return { ok: true, value: parser.parse(text) };
  } catch (err) {
    if (err instanceof JsoncError || err instanceof Json5Error || err instanceof YamlSubsetError || err instanceof TomlSubsetError) {
      return { ok: false, reason: `not valid ${parser.name}: ${err.message}` };
    }
    // Anything else (a RangeError from a pathological input, say) still only skips this file.
    return { ok: false, reason: `could not be parsed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Why a parsed value stands for a part of the file that was not interpreted, or undefined for an ordinary value. */
export function unreadableReason(value: unknown): string | undefined {
  return value instanceof UnreadableSection ? `uses YAML the auditor does not read (${value.reason})` : undefined;
}
