/**
 * @file toolCatalog.ts
 * @description The tool definitions each server last gave the client, read
 * from the logged `tools/list` traffic.
 *
 * Callers feed every traffic entry to {@link ToolCatalog.observe} and are told
 * when a server's listing is complete. What this hides:
 * - which entries matter: successful, client-initiated `tools/list` calls;
 * - pagination: a listing starts with a request that has no `cursor` and is
 *   complete when a page has no `nextCursor`; pages in between are joined;
 * - repeats: the traffic log reports an entry when it is added and again when
 *   its response arrives, and a listing is reported once;
 * - malformed input: anything that is not an object with a string `name` is
 *   skipped, so consumers can rely on {@link ToolDefinition.name}.
 *
 * A client that stops after the first page never completes a listing, and
 * none is reported for it; partial listings would make every later comparison
 * look like tools were removed.
 */

import type { McpTrafficEntry } from "./trafficLog";

/** One tool exactly as the server described it (`name`, `description`, `inputSchema`, `_meta`, ...). */
export interface ToolDefinition {
  readonly name: string;
  readonly [field: string]: unknown;
}

/** A complete `tools/list` answer from one server. */
export interface ToolListing {
  readonly server: string;
  readonly tools: readonly ToolDefinition[];
}

/** A listing with more tools than this is dropped; protects against a server that pages forever. */
const MAX_TOOLS_PER_LISTING = 5000;

/** Tracks paginated `tools/list` responses per server to assemble complete tool catalogs. */
export class ToolCatalog {
  private readonly latest = new Map<string, ToolListing>();
  /** Pages joined so far, per server, for a listing that is not complete yet. */
  private readonly partial = new Map<string, ToolDefinition[]>();
  private readonly seen = new WeakSet<McpTrafficEntry>();

  /**
   * @returns the server's listing when `entry` completes one, otherwise undefined
   */
  observe(entry: McpTrafficEntry): ToolListing | undefined {
    if (!this.isEligibleListing(entry)) return undefined;
    this.seen.add(entry);
    const result = asRecord(entry.result);
    const joined = this.joinPage(entry.server, result, asRecord(entry.params)?.cursor === undefined);
    if (joined === undefined) return undefined;
    return this.finalizePage(entry.server, joined, typeof result?.nextCursor === "string");
  }

  private isEligibleListing(entry: McpTrafficEntry): boolean {
    return entry.method === "tools/list" && entry.initiator !== "server" && entry.status === "success" && !this.seen.has(entry);
  }

  private joinPage(server: string, result: Record<string, unknown> | undefined, firstPage: boolean): ToolDefinition[] | undefined {
    const page = Array.isArray(result?.tools) ? result.tools.filter(isToolDefinition) : [];
    if (firstPage) return page;
    const prev = this.partial.get(server);
    return prev === undefined ? undefined : [...prev, ...page];
  }

  private finalizePage(server: string, joined: ToolDefinition[], hasNext: boolean): ToolListing | undefined {
    if (joined.length > MAX_TOOLS_PER_LISTING) {
      this.partial.delete(server);
      return undefined;
    }
    if (hasNext) {
      this.partial.set(server, joined);
      return undefined;
    }
    this.partial.delete(server);
    const listing: ToolListing = { server, tools: joined };
    this.latest.set(server, listing);
    return listing;
  }

  /** The most recent complete listing of every server, in no particular order. */
  listings(): ToolListing[] {
    return [...this.latest.values()];
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isToolDefinition(value: unknown): value is ToolDefinition {
  const record = asRecord(value);
  return record !== undefined && typeof record.name === "string";
}
