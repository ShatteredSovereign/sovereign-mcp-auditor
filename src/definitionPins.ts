/**
 * @file definitionPins.ts
 * @description Remembers the tool definitions a user accepted for each server
 * and reports how a new listing differs from them.
 *
 * This is the rug-pull check: a server can change a tool's description or
 * schema after it was first approved, and the model reads whatever the
 * current text says. The approach follows Invariant Labs' mcp-scan (tool
 * pinning by hash) and the OWASP MCP Security Cheat Sheet: the *whole*
 * definition is hashed (description, every schema, annotations, `_meta`), not
 * only the description, because a flipped `readOnlyHint` or a new parameter
 * description changes behaviour as much as new prose does.
 *
 * Contract:
 * - Trust on first use: the first listing seen for a server is pinned as-is
 *   and reported as `first-seen`. That says nothing about whether it is safe.
 * - A changed listing is reported on every check until {@link accept} pins it;
 *   a rug pull is never accepted silently.
 * - The endpoint (command line or URL) is part of the pin. The same tools
 *   served by a different program behind the same name count as a change.
 * - Definitions are compared in canonical form, so key order and tool order do
 *   not matter.
 * - Storage is any key/value store with VS Code's `Memento` shape. Corrupt or
 *   foreign stored values are treated as "nothing pinned".
 */

import { createHash } from "crypto";
import { canonicalJson } from "./canonicalJson";
import type { ToolDefinition } from "./toolCatalog";

/** The subset of `vscode.Memento` the pins need. */
export interface PinStorage {
  keys(): readonly string[];
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

/** What changed about one tool, with both versions in canonical, indented form. */
export interface ToolChange {
  readonly tool: string;
  readonly kind: "added" | "removed" | "modified";
  /** Top-level fields that differ (`description`, `inputSchema`, `annotations`, ...). */
  readonly fields: readonly string[];
  readonly before?: string;
  readonly after?: string;
}

export type PinCheck =
  | { readonly status: "first-seen" | "unchanged" }
  | {
      readonly status: "changed";
      readonly endpointChanged: boolean;
      readonly changes: readonly ToolChange[];
      /** Whole listings, pinned and current, in canonical form for a side-by-side diff. */
      readonly pinnedText: string;
      readonly currentText: string;
    };

interface StoredPin {
  readonly version: 1;
  /**
   * SHA-256 of the command line or URL, or "" when unknown. Hashed because a
   * command line can carry tokens (`--api-key ...`), and pins persist.
   */
  readonly endpoint: string;
  /** Canonical JSON per tool name. */
  readonly tools: Record<string, string>;
}

const KEY_PREFIX = "toolPins.v1:";

/** Persists pinned MCP tool definitions per server and detects schema drift. */
export class DefinitionPins {
  constructor(private readonly storage: PinStorage) {}

  /**
   * Compare `tools` from `server`, launched as `endpoint`, with the pin.
   * Pins the listing when nothing is pinned yet.
   */
  async check(server: string, endpoint: string, tools: readonly ToolDefinition[]): Promise<PinCheck> {
    const current = toPin(endpoint, tools);
    const pinned = this.read(server);
    if (!pinned) {
      await this.storage.update(KEY_PREFIX + server, current);
      return { status: "first-seen" };
    }
    // An unknown endpoint (the server was not found in the config) is not evidence of a swap.
    const endpointChanged = pinned.endpoint !== "" && current.endpoint !== "" && pinned.endpoint !== current.endpoint;
    const changes = compareTools(pinned.tools, current.tools);
    if (!endpointChanged && changes.length === 0) return { status: "unchanged" };
    return {
      status: "changed",
      endpointChanged,
      changes,
      pinnedText: listingText(pinned),
      currentText: listingText(current),
    };
  }

  /** Pin `tools` as the accepted definitions for `server`. */
  async accept(server: string, endpoint: string, tools: readonly ToolDefinition[]): Promise<void> {
    await this.storage.update(KEY_PREFIX + server, toPin(endpoint, tools));
  }

  /** Forget the pin for `server`; its next listing is treated as first seen. */
  async forget(server: string): Promise<void> {
    await this.storage.update(KEY_PREFIX + server, undefined);
  }

  /** Forget every pin. */
  async forgetAll(): Promise<void> {
    for (const key of this.storage.keys()) {
      if (key.startsWith(KEY_PREFIX)) await this.storage.update(key, undefined);
    }
  }

  private read(server: string): StoredPin | undefined {
    const value = this.storage.get<unknown>(KEY_PREFIX + server);
    if (value === null || typeof value !== "object") return undefined;
    const pin = value as Partial<StoredPin>;
    if (pin.version !== 1 || typeof pin.endpoint !== "string" || pin.tools === null || typeof pin.tools !== "object") return undefined;
    return pin as StoredPin;
  }
}

/** A short, stable fingerprint of a whole listing, for "have I already reported this one?" checks. */
export function listingFingerprint(endpoint: string, tools: readonly ToolDefinition[]): string {
  return createHash("sha256").update(listingText(toPin(endpoint, tools))).digest("hex").slice(0, 16);
}

function toPin(endpoint: string, tools: readonly ToolDefinition[]): StoredPin {
  const byName = Object.create(null) as Record<string, string>;
  // A duplicate name keeps the last definition, as a client building a lookup table would.
  for (const tool of tools) byName[tool.name] = canonicalJson(tool, 2);
  const endpointHash = endpoint === "" ? "" : createHash("sha256").update(endpoint).digest("hex");
  return { version: 1, endpoint: endpointHash, tools: byName };
}

function diffOneTool(tool: string, was: string | undefined, now: string | undefined): ToolChange | null {
  if (was === now) return null;
  if (was === undefined) return { tool, kind: "added", fields: [], ...(now !== undefined ? { after: now } : {}) };
  if (now === undefined) return { tool, kind: "removed", fields: [], before: was };
  return { tool, kind: "modified", fields: changedFields(was, now), before: was, after: now };
}

function compareTools(before: Record<string, string>, after: Record<string, string>): ToolChange[] {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return names.map((tool) => diffOneTool(tool, before[tool], after[tool])).filter((c): c is ToolChange => c !== null);
}

/** Field name reported when a pinned or current definition is not a JSON object. */
const UNPARSABLE_DEFINITION = "(unparsable definition)";

function changedFields(before: string, after: string): string[] {
  const a = parseObject(before);
  const b = parseObject(after);
  // A definition that cannot be parsed has unknown fields; name that instead of reporting none.
  if (a === null || b === null) return [UNPARSABLE_DEFINITION];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((field) => canonicalJson(a[field]) !== canonicalJson(b[field]))
    .sort();
}

/** The stored definition as an object, or null when it is not a JSON object (for example corrupt storage). */
function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** One document holding every tool of a pin, sorted by name, for diffing. */
function listingText(pin: StoredPin): string {
  const header = `// endpoint fingerprint: ${pin.endpoint ? pin.endpoint.slice(0, 16) : "(unknown)"}\n`;
  const body = Object.keys(pin.tools)
    .sort()
    .map((name) => pin.tools[name])
    .join(",\n");
  return `${header}[\n${body}\n]\n`;
}
