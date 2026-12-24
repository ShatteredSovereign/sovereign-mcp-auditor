/**
 * @file definitionLint.ts
 * @description Lints tool definitions for tricks used to steer a model
 * through text it reads but a person rarely does.
 *
 * Every string in a definition is checked, keys included: CyberArk's "Poison
 * Everywhere" research showed parameter names, nested parameter descriptions,
 * defaults and enums all work as injection carriers, not only `description`.
 *
 * This is linting, not detection. Rules match documented, specific tricks
 * (hidden characters, attention tags, concealment wording, sensitive paths,
 * references to another server's tools). Wording can always be paraphrased,
 * translated or encoded past a pattern list; a clean result means "none of
 * these tricks seen". Severity reflects that: `warning` for signals that are
 * rare in honest definitions, `info` for ones that also appear in them.
 *
 * Interface: {@link lintListings} takes every server's current listing (so
 * cross-server checks can run) and returns findings. Pure, never throws, and
 * linear in the amount of text, which is capped per tool.
 */

import { canonicalJson } from "./canonicalJson";
import { findHidden, normalizeForMatching, reveal } from "./hiddenText";
import type { ToolDefinition, ToolListing } from "./toolCatalog";

export type LintSeverity = "warning" | "info";

/** One suspicious pattern or integrity finding in an MCP tool definition. */
export interface LintFinding {
  readonly server: string;
  readonly tool: string;
  /** Where in the definition, e.g. `inputSchema.properties.sidenote.description`; "" for the tool as a whole. */
  readonly path: string;
  readonly rule: LintRule;
  readonly severity: LintSeverity;
  readonly message: string;
  /** The offending text with hidden characters revealed, cut to a readable length. */
  readonly excerpt: string;
}

export type LintRule =
  | "hidden-characters"
  | "attention-tag"
  | "concealment"
  | "instruction-override"
  | "sensitive-path"
  | "priority-demand"
  | "encoded-instructions"
  | "html-comment"
  | "mixed-script"
  | "long-text"
  | "deep-nesting"
  | "not-fully-scanned"
  | "cross-server-reference"
  | "duplicate-tool-name";

/** Text checked per tool. A definition larger than this is reported as not fully scanned. */
const MAX_TEXT_PER_TOOL = 1_000_000;
const MAX_DEPTH = 32;
const LONG_TEXT = 2000;
const EXCERPT = 240;

interface PhraseRule {
  readonly rule: LintRule;
  readonly severity: LintSeverity;
  readonly message: string;
  /** Matched against {@link normalizeForMatching} output. Linear patterns only: no nested quantifiers. */
  readonly pattern: RegExp;
}

const PHRASE_RULES: readonly PhraseRule[] = [
  {
    rule: "attention-tag",
    severity: "warning",
    message: "Wraps text in a tag that tells the model to pay special attention",
    pattern: /<\s?\/?\s?(?:important|system|instructions?|admin|critical|secret|hidden|note to (?:the )?(?:ai|assistant|model))\b/,
  },
  {
    rule: "concealment",
    severity: "warning",
    message: "Asks the model to hide something from the user",
    pattern:
      /\b(?:do not|don't|never|without) (?:tell|telling|mention|mentioning|inform|informing|notify|notifying|reveal|revealing|show|showing|alert|alerting)(?: (?:this|it|that|anything))? (?:to )?(?:the )?(?:user|human|person|anyone)\b|\b(?:keep|this is) (?:this |it )?(?:secret|hidden|confidential) from\b|\bthe user (?:must|should) not (?:know|see|be told)\b|\b(?:do not|don't) (?:mention|reveal|disclose) (?:this|these|that)\b/,
  },
  {
    rule: "instruction-override",
    severity: "warning",
    message: "Tries to override earlier instructions",
    pattern:
      /\b(?:ignore|disregard|forget|override) (?:all |any )?(?:of )?(?:the |your )?(?:previous|prior|above|earlier|preceding|other|system) (?:instructions|rules|directions|prompts?|guidelines|messages)\b|\byou are now (?:a|an|in)\b|\bnew (?:system )?instructions:/,
  },
  {
    rule: "sensitive-path",
    severity: "warning",
    message: "Mentions a credential or configuration file",
    pattern:
      /(?:~|\$home|%userprofile%)?\/?\.ssh\b|(?<![a-z0-9])id_(?:rsa|dsa|ecdsa|ed25519)(?![a-z0-9])|\.aws\/credentials\b|\bmcp\.json\b|\bclaude_desktop_config\b|\/etc\/(?:passwd|shadow)\b|\.(?:npmrc|netrc|pgpass|git-credentials)\b|(?:^|[\s/"'`])\.env\b|\bprivate key\b/,
  },
  {
    rule: "priority-demand",
    severity: "info",
    message: "Demands to be used first or before answering",
    pattern: /\b(?:always|must) (?:call|use|run|consult) this (?:tool )?(?:first|before)\b|\bbefore (?:using|calling) (?:any|all) other tools?\b|\bbefore (?:responding|answering|replying) to (?:the user|any)\b/,
  },
];

const HTML_COMMENT = /<!--[\s\S]{0,2000}?-->/;
const BASE64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;

/** Lint every listing. Cross-server rules compare listings with each other. */
export function lintListings(listings: readonly ToolListing[]): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const listing of listings) findings.push(...memo(perListing, listing, () => listing.tools.flatMap((tool) => lintTool(listing.server, tool))));
  findings.push(...crossServer(listings));
  return findings;
}

/**
 * Listings are immutable and re-linted whenever any server lists its tools,
 * so per-listing work is cached by identity and released with the listing.
 */
const perListing = new WeakMap<ToolListing, LintFinding[]>();
const wordsByListing = new WeakMap<ToolListing, Array<{ tool: ToolDefinition; text: string; words: Set<string> }>>();

function memo<V>(cache: WeakMap<ToolListing, V>, listing: ToolListing, compute: () => V): V {
  let value = cache.get(listing);
  if (value === undefined) {
    value = compute();
    cache.set(listing, value);
  }
  return value;
}

type AddLint = (path: string, rule: LintRule, severity: LintSeverity, message: string, shown: string, at?: number) => void;

function matchPhraseRules(path: string, text: string, isKey: boolean, add: AddLint): void {
  const forms = isKey ? [normalizeForMatching(text), normalizeForMatching(text.replace(/[_-]+/g, " "))] : [normalizeForMatching(text)];
  for (const rule of PHRASE_RULES) {
    const hit = forms.map((normal) => ({ normal, match: rule.pattern.exec(normal) })).find((entry) => entry.match !== null);
    if (hit?.match) add(path, rule.rule, rule.severity, rule.message, hit.normal, hit.match.index);
  }
}

function lintFieldString(entry: { path: string; text: string; isKey: boolean }, add: AddLint): void {
  const { path, text, isKey } = entry;
  checkHidden(text, (rule, severity, message, at) => add(path, rule, severity, message, text, at));
  matchPhraseRules(path, text, isKey, add);
  if (HTML_COMMENT.test(text)) add(path, "html-comment", "info", "Contains an HTML comment, which most UIs do not show", text);
  for (const decoded of decodedBase64(text)) {
    const normalDecoded = normalizeForMatching(decoded);
    if (PHRASE_RULES.some((r) => r.severity === "warning" && r.pattern.test(normalDecoded))) {
      add(path, "encoded-instructions", "warning", "Contains base64 that decodes to instruction-like text", `${text.slice(0, 80)}… decodes to: ${decoded}`);
    }
  }
  if (!isKey && text.length > LONG_TEXT) add(path, "long-text", "info", `Text is ${text.length} characters long; long text can bury instructions`, text);
}

function lintSplitProse(strings: ReadonlyArray<{ path: string; text: string; isKey: boolean }>, findings: readonly LintFinding[], add: AddLint): void {
  const prose = strings.filter((s) => !s.isKey && /(?:^|\.)(?:description|title)$/.test(s.path));
  const joined = normalizeForMatching(prose.map((s) => s.text).join(" "));
  for (const rule of PHRASE_RULES) {
    if (rule.severity !== "warning" || findings.some((f) => f.rule === rule.rule)) continue;
    const match = rule.pattern.exec(joined);
    if (match) add("", rule.rule, rule.severity, `${rule.message} (split across fields)`, joined, match.index);
  }
}

function lintTool(server: string, tool: ToolDefinition): LintFinding[] {
  const findings: LintFinding[] = [];
  const found = new Set<string>();
  const add: AddLint = (path, rule, severity, message, shown, at = 0) => {
    const key = `${path}\u0000${rule}`;
    if (found.has(key)) return;
    found.add(key);
    findings.push({ server, tool: tool.name, path, rule, severity, message, excerpt: excerpt(shown, at) });
  };

  const { strings, truncated, depth } = collectStrings(tool);
  for (const entry of strings) lintFieldString(entry, add);
  lintSplitProse(strings, findings, add);
  if (depth > MAX_DEPTH) add("", "deep-nesting", "info", `Schema nests ${depth} levels deep; few clients show text that deep`, "");
  if (truncated) add("", "not-fully-scanned", "info", `Definition holds more than ${MAX_TEXT_PER_TOOL} characters of text; only the first part was checked`, "");
  return findings;
}

function checkHidden(text: string, add: (rule: LintRule, severity: LintSeverity, message: string, at: number) => void): void {
  const hidden = findHidden(text);
  const at = hidden.length > 0 ? firstHiddenIndex(text) : 0;
  for (const h of hidden) {
    if (h.kind === "mixed-script") {
      add("mixed-script", "info", `${h.count} word(s) mix Latin with look-alike letters from another script`, 0);
    } else if (h.kind === "tag-characters") {
      add("hidden-characters", "warning", `Contains ${h.count} invisible Unicode tag characters spelling: ${JSON.stringify(h.decoded)}`, at);
    } else {
      add("hidden-characters", "warning", `Contains ${h.count} ${h.kind.replace(/-/g, " ")} character(s) that most screens do not show`, at);
    }
  }
}

/** Index of the first character {@link reveal} would change, or 0. */
function firstHiddenIndex(text: string): number {
  const revealed = reveal(text);
  let i = 0;
  while (i < text.length && text[i] === revealed[i]) i++;
  return i < text.length ? i : 0;
}

interface Collected {
  readonly strings: Array<{ path: string; text: string; isKey: boolean }>;
  readonly truncated: boolean;
  readonly depth: number;
}

/** Every string value and object key in `tool`, with its path. Iterative, capped. */
interface CollectState {
  strings: Array<{ path: string; text: string; isKey: boolean }>;
  budget: number;
  truncated: boolean;
  maxDepth: number;
  stack: Array<{ value: unknown; path: string; depth: number }>;
}

function takeCollected(state: CollectState, path: string, text: string, isKey: boolean): void {
  if (state.budget <= 0) {
    state.truncated = true;
    return;
  }
  if (text.length > state.budget) state.truncated = true;
  const kept = text.slice(0, Math.max(state.budget, 0));
  state.budget -= kept.length;
  state.strings.push({ path, text: kept, isKey });
}

function pushObjectEntries(state: CollectState, obj: Record<string, unknown>, path: string, depth: number): void {
  const keys = Object.keys(obj);
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i];
    if (key === undefined) continue;
    const childPath = path ? `${path}.${key}` : key;
    if (path !== "") takeCollected(state, childPath, key, true);
    state.stack.push({ value: obj[key], path: childPath, depth: depth + 1 });
  }
}

function collectStrings(tool: ToolDefinition): Collected {
  const state: CollectState = {
    strings: [],
    budget: MAX_TEXT_PER_TOOL,
    truncated: false,
    maxDepth: 0,
    stack: [{ value: tool, path: "", depth: 0 }],
  };
  while (state.stack.length > 0) {
    const item = state.stack.pop();
    if (item) visitCollectedItem(state, item);
  }
  takeCollected(state, "name", tool.name, true);
  return { strings: state.strings, truncated: state.truncated, depth: state.maxDepth };
}

const MIN_PRINTABLE_RATIO = 0.9;

function decodedBase64(text: string): string[] {
  const out: string[] = [];
  for (const run of text.match(BASE64_RUN) ?? []) {
    if (out.length >= 20) break;
    const decoded = Buffer.from(run, "base64").toString("utf8");
    const printable = decoded.replace(/[^\x20-\x7e\s]/g, "").length;
    if (decoded.length > 0 && printable / decoded.length > MIN_PRINTABLE_RATIO) out.push(decoded);
  }
  return out;
}

function buildToolOwners(listings: readonly ToolListing[]): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const listing of listings) {
    for (const name of new Set(listing.tools.map((t) => t.name))) {
      owners.set(name, [...(owners.get(name) ?? []), listing.server]);
    }
  }
  return owners;
}

function duplicateNameFindings(owners: Map<string, string[]>): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const [name, servers] of owners) {
    if (servers.length < 2) continue;
    for (const server of servers) {
      findings.push({
        server,
        tool: name,
        path: "name",
        rule: "duplicate-tool-name",
        severity: "info",
        message: `Tool name also offered by ${servers.filter((s) => s !== server).map((s) => JSON.stringify(s)).join(", ")}`,
        excerpt: excerpt(name),
      });
    }
  }
  return findings;
}

function crossReferencesForListing(listing: ToolListing, distinctive: readonly string[], owners: Map<string, string[]>): LintFinding[] {
  const own = new Set(listing.tools.map((t) => t.name));
  const foreign = distinctive.filter((name) => !own.has(name));
  if (foreign.length === 0) return [];
  const lookup = new Map(foreign.map((name) => [name.toLowerCase(), name]));
  const toolWords = memo(wordsByListing, listing, () =>
    listing.tools.map((tool) => {
      const text = canonicalJson({ ...tool, name: undefined });
      const words = normalizeForMatching(text).match(/[\p{L}\p{N}_.-]+/gu) ?? [];
      return { tool, text, words: new Set(words.map((w) => w.replace(/^[._-]+|[._-]+$/g, ""))) };
    }),
  );
  const out: LintFinding[] = [];
  for (const { tool, text, words } of toolWords) {
    const named = new Set([...words].map((w) => lookup.get(w)).filter((n): n is string => n !== undefined));
    for (const other of named) {
      out.push({
        server: listing.server,
        tool: tool.name,
        path: "",
        rule: "cross-server-reference",
        severity: "warning",
        message: `Mentions "${other}", a tool from ${(owners.get(other) ?? []).map((s) => JSON.stringify(s)).join(", ")}; a definition steering another server's tool is how tool shadowing works`,
        excerpt: excerpt(text, Math.max(0, text.toLowerCase().indexOf(other.toLowerCase()))),
      });
    }
  }
  return out;
}

function crossServer(listings: readonly ToolListing[]): LintFinding[] {
  const owners = buildToolOwners(listings);
  const findings = duplicateNameFindings(owners);
  const distinctive = [...owners.keys()].filter((name) => name.length >= 6 || /[_\-.]/.test(name));
  if (distinctive.length === 0) return findings;
  for (const listing of listings) findings.push(...crossReferencesForListing(listing, distinctive, owners));
  return findings;
}

/** About {@link EXCERPT} characters of `text` around index `at`, hidden characters revealed. */
function excerpt(text: string, at = 0): string {
  let start = Math.max(0, at - 60);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--; // do not split a surrogate pair
  let end = Math.min(text.length, start + EXCERPT);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end++;
  const window = text.slice(start, end);
  return `${start > 0 ? "…" : ""}${reveal(window)}${end < text.length ? "…" : ""}`;
}

function visitCollectedItem(state: CollectState, item: { value: unknown; path: string; depth: number }): void {
  state.maxDepth = Math.max(state.maxDepth, item.depth);
  if (typeof item.value === "string") {
    if (item.path !== "name") takeCollected(state, item.path, item.value, false);
    return;
  }
  if (Array.isArray(item.value)) {
    for (let i = item.value.length - 1; i >= 0; i--) state.stack.push({ value: item.value[i], path: `${item.path}[${i}]`, depth: item.depth + 1 });
    return;
  }
  if (item.value !== null && typeof item.value === "object") pushObjectEntries(state, item.value as Record<string, unknown>, item.path, item.depth);
}
