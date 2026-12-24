/**
 * @file argumentWarnings.ts
 * @description Decides when a `tools/call` deserves a credential warning and
 * words it. The scanning itself is {@link scanArguments}.
 *
 * Contract: feed it every traffic entry (new and updated, any method); it
 * looks at each `tools/call` request once and calls `notify` at most once per
 * server, tool and kind of credential for the life of the object (one editor
 * window), so a tool called in a loop does not flood the user. The message
 * never contains the credential, only a redacted hint. Nothing is blocked:
 * by the time the entry exists the proxy has already forwarded the call.
 */

import { scanArguments, type ArgumentFinding } from "./argumentScan";
import type { McpTrafficEntry } from "./trafficLog";

export type Notify = (message: string) => unknown;

/** Findings named in one message; the rest are counted. */
const MAX_LISTED = 3;

const MAX_LABEL_LEN = 60;

/** Watches proxied tool calls and emits one-time warnings when arguments look like credentials. */
export class ArgumentWarnings {
  private readonly announced = new Set<string>();
  private readonly checked = new WeakSet<McpTrafficEntry>();

  constructor(private readonly notify: Notify) {}

  observe(entry: McpTrafficEntry): void {
    if (entry.method !== "tools/call" || this.checked.has(entry)) return;
    this.checked.add(entry);
    const params = entry.params as { name?: unknown; arguments?: unknown } | undefined;
    if (!params || typeof params !== "object") return;
    const tool = typeof params.name === "string" ? params.name : "(unnamed tool)";
    const groups = this.collectNewGroups(entry.server, tool, scanArguments(params.arguments));
    if (groups.length > 0) this.notify(describe(entry.server, tool, groups));
  }

  private collectNewGroups(server: string, tool: string, findings: readonly ArgumentFinding[]): Array<{ first: ArgumentFinding; count: number }> {
    const byKind = new Map<string, { first: ArgumentFinding; count: number }>();
    for (const f of findings) {
      const key = [server, tool, f.kind].join("\u0000");
      if (this.announced.has(key) && !byKind.has(key)) continue;
      this.announced.add(key);
      const group = byKind.get(key);
      if (group) group.count++;
      else byKind.set(key, { first: f, count: 1 });
    }
    return [...byKind.values()];
  }
}

function describe(server: string, tool: string, groups: ReadonlyArray<{ first: ArgumentFinding; count: number }>): string {
  const listed = groups.slice(0, MAX_LISTED).map(({ first: f, count }) => `${f.label} at ${short(f.path, MAX_LABEL_LEN)} (${f.redacted})${count > 1 ? ` and ${count - 1} more like it` : ""}`);
  const more = groups.length > MAX_LISTED ? `, and ${groups.length - MAX_LISTED} other kinds` : "";
  return (
    `MCP Auditor: a call to "${short(tool, MAX_LABEL_LEN)}" on "${short(server, MAX_LABEL_LEN)}" included what looks like ${listed.join("; ")}${more}. ` +
    "The call was already sent (the auditor only warns). If that credential should not have gone to this server, rotate it."
  );
}

/** Server- or model-chosen text in a one-line notification: no control characters, bounded length. */
function short(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
