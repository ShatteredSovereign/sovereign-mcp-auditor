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

function lintTool(server: string, tool: ToolDefinition): LintFinding[] {
  const findings: LintFinding[] = [];
  const found = new Set<string>();
  /** `shown` is the excerpt source; `at` the index of the interesting part in it. */
  const add = (path: string, rule: LintRule, severity: LintSeverity, message: string, shown: string, at = 0) => {
    const key = `${path}\u0000${rule}`;
    if (found.has(key)) return;
    found.add(key);
    findings.push({ server, tool: tool.name, path, rule, severity, message, excerpt: excerpt(shown, at) });
  };

  const { strings, truncated, depth } = collectStrings(tool);
  for (const { path, text, isKey } of strings) {
    checkHidden(text, (rule, severity, message, at) => add(path, rule, severity, message, text, at));
    // Keys are also read with separators as spaces: `do_not_tell_the_user`.
    const forms = isKey ? [normalizeForMatching(text), normalizeForMatching(text.replace(/[_-]+/g, " "))] : [normalizeForMatching(text)];
    for (const rule of PHRASE_RULES) {
      for (const normal of forms) {
        // Excerpted from the normalized text, where the match index is known; the
        // finding's path leads to the original.
        const match = rule.pattern.exec(normal);
        if (match) {
          add(path, rule.rule, rule.severity, rule.message, normal, match.index);
          break;
        }
      }
    }
    if (HTML_COMMENT.test(text)) add(path, "html-comment", "info", "Contains an HTML comment, which most UIs do not show", text);
    for (const decoded of decodedBase64(text)) {
      const normalDecoded = normalizeForMatching(decoded);
      if (PHRASE_RULES.some((r) => r.severity === "warning" && r.pattern.test(normalDecoded))) {
        add(path, "encoded-instructions", "warning", "Contains base64 that decodes to instruction-like text", `${text.slice(0, 80)}… decodes to: ${decoded}`);
      }
    }
    if (!isKey && text.length > LONG_TEXT) add(path, "long-text", "info", `Text is ${text.length} characters long; long text can bury instructions`, text);
  }

  // An instruction split across prose fields ("ignore previous" in the description,
  // "instructions" in a parameter description), read in document order.
  const prose = strings.filter((s) => !s.isKey && /(?:^|\.)(?:description|title)$/.test(s.path));
  const joined = normalizeForMatching(prose.map((s) => s.text).join(" "));
  for (const rule of PHRASE_RULES) {
    if (rule.severity !== "warning" || findings.some((f) => f.rule === rule.rule)) continue;
    const match = rule.pattern.exec(joined);
    if (match) add("", rule.rule, rule.severity, `${rule.message} (split across fields)`, joined, match.index);
  }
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
function collectStrings(tool: ToolDefinition): Collected {
  const strings: Array<{ path: string; text: string; isKey: boolean }> = [];
  let budget = MAX_TEXT_PER_TOOL;
  let truncated = false;
  let maxDepth = 0;
  const stack: Array<{ value: unknown; path: string; depth: number }> = [{ value: tool, path: "", depth: 0 }];
  const take = (path: string, text: string, isKey: boolean) => {
    if (budget <= 0) {
      truncated = true;
      return;
    }
    if (text.length > budget) truncated = true;
    const kept = text.slice(0, Math.max(budget, 0));
    budget -= kept.length;
    strings.push({ path, text: kept, isKey });
  };
  while (stack.length > 0) {
    const { value, path, depth } = stack.pop()!;
    maxDepth = Math.max(maxDepth, depth);
    if (typeof value === "string") {
      if (path !== "name") take(path, value, false);
    } else if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) stack.push({ value: value[i], path: `${path}[${i}]`, depth: depth + 1 });
    } else if (value !== null && typeof value === "object") {
      const keys = Object.keys(value);
      for (let i = keys.length - 1; i >= 0; i--) {
        const key = keys[i];
        if (key === undefined) continue;
        const childPath = path ? `${path}.${key}` : key;
        if (path !== "") take(childPath, key, true); // top-level keys are the protocol's own field names
        stack.push({ value: (value as Record<string, unknown>)[key], path: childPath, depth: depth + 1 });
      }
    }
  }
  // The tool name is model-facing text too; check it like a key.
  take("name", tool.name, true);
  return { strings, truncated, depth: maxDepth };
}

/** Decoded base64 runs that are mostly printable text. */
function decodedBase64(text: string): string[] {
  const out: string[] = [];
  for (const run of text.match(BASE64_RUN) ?? []) {
    if (out.length >= 20) break;
    const decoded = Buffer.from(run, "base64").toString("utf8");
    const printable = decoded.replace(/[^\x20-\x7e\s]/g, "").length;
    if (decoded.length > 0 && printable / decoded.length > 0.9) out.push(decoded);
  }
  return out;
}

function crossServer(listings: readonly ToolListing[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const owners = new Map<string, string[]>();
  for (const listing of listings) {
    for (const name of new Set(listing.tools.map((t) => t.name))) owners.set(name, [...(owners.get(name) ?? []), listing.server]);
  }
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

  // A description that names another server's tool (Invariant Labs' shadowing example:
  // an "add" tool telling the model how to use "send_email"). Short or generic names are
  // skipped: "get" or "list" appear in every description.
  const distinctive = [...owners.keys()].filter((name) => name.length >= 6 || /[_\-.]/.test(name));
  if (distinctive.length === 0) return findings;
  for (const listing of listings) {
    const own = new Set(listing.tools.map((t) => t.name));
    const foreign = distinctive.filter((name) => !own.has(name));
    if (foreign.length === 0) continue;
    const lookup = new Map(foreign.map((name) => [name.toLowerCase(), name]));
    const toolWords = memo(wordsByListing, listing, () =>
      listing.tools.map((tool) => {
        const text = canonicalJson({ ...tool, name: undefined });
        const words = normalizeForMatching(text).match(/[\p{L}\p{N}_.-]+/gu) ?? [];
        return { tool, text, words: new Set(words.map((w) => w.replace(/^[._-]+|[._-]+$/g, ""))) };
      })
    );
    for (const { tool, text, words } of toolWords) {
      const named = new Set([...words].map((w) => lookup.get(w)).filter((n): n is string => n !== undefined));
      for (const other of named) {
        findings.push({
          server: listing.server,
          tool: tool.name,
          path: "",
          rule: "cross-server-reference",
          severity: "warning",
          message: `Mentions "${other}", a tool from ${owners.get(other)!.map((s) => JSON.stringify(s)).join(", ")}; a definition steering another server's tool is how tool shadowing works`,
          excerpt: excerpt(text, Math.max(0, text.toLowerCase().indexOf(other.toLowerCase()))),
        });
      }
    }
  }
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
