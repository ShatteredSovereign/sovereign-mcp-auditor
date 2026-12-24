/**
 * @file htmlScan.ts
 * @description Reads an MCP App's HTML bundle as text and reports what it
 * would load, where it could send data, and what it hides. Nothing is parsed
 * by a browser engine, rendered or executed: the tokenizer below only finds
 * tags, attributes, comments, scripts and styles, which is all these checks need.
 *
 * Interface: {@link scanHtml}. It never throws and is linear in the input:
 * the tokenizer moves forward only, every regex has bounded quantifiers or a
 * negated class that ends at its own terminator, and at most
 * {@link MAX_HTML_CHARS} characters are read.
 *
 * Static reading has a ceiling. Script that builds a URL at run time
 * (`"ht" + "tps://"`, `atob(...)`) hides its origin; such scripts are reported
 * as "builds code or URLs at run time" so a person knows to look closer.
 */

import { createHash } from "crypto";
import { findHidden, type HiddenFinding } from "./hiddenText";

export const MAX_HTML_CHARS = 5_000_000;
const MAX_SRCDOC_DEPTH = 3;

/**
 * How a URL is used, matching the MCP Apps CSP lists it must be declared in:
 * `connect` (connectDomains), `resource` (resourceDomains), `frame`
 * (frameDomains), `base` (baseUriDomains). `navigate` (links, form posts,
 * redirects) is not covered by any list and is reported on its own.
 */
export type UrlUse = "connect" | "resource" | "frame" | "base" | "navigate";

/** An external URL reference found inside an MCP App HTML bundle. */
export interface UrlReference {
  readonly origin: string;
  readonly use: UrlUse;
  /** Where it was seen, e.g. `<img src>`, `script`, `style`. */
  readonly where: string;
}

export type BehaviorRule =
  | "network-request"
  | "beacon"
  | "websocket"
  | "form-submit"
  | "redirect"
  | "open-window"
  | "postmessage-any-origin"
  | "remote-code"
  | "dynamic-code"
  | "reads-storage";

/** A notable runtime behavior (remote script, form submit, redirect, beacon) in an HTML bundle. */
export interface Behavior {
  readonly rule: BehaviorRule;
  readonly where: string;
  readonly count: number;
}

/** Summary of URLs, scripts, CSP directives, and behaviors extracted from an HTML bundle. */
export interface HtmlScan {
  readonly chars: number;
  readonly sha256: string;
  readonly truncated: boolean;
  readonly counts: { readonly scripts: number; readonly inlineScripts: number; readonly iframes: number; readonly forms: number; readonly eventHandlers: number };
  /** External references, one per origin, use and place. */
  readonly urls: readonly UrlReference[];
  readonly behaviors: readonly Behavior[];
  /** Hidden characters in text, comments and attribute values. */
  readonly hidden: readonly HiddenFinding[];
  /** A `<meta http-equiv="Content-Security-Policy">` policy, if the bundle sets one itself. */
  readonly metaCsp?: string;
}

const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "noscript"]);
/** Attributes that load something without the user doing anything. */
const LOADING_ATTRS: Record<string, UrlUse> = { src: "resource", srcset: "resource", poster: "resource", background: "resource", data: "resource" };

/** Script patterns, matched per script; each finds a call, not a word. */
const SCRIPT_RULES: ReadonlyArray<{ rule: BehaviorRule; pattern: RegExp }> = [
  { rule: "network-request", pattern: /\bfetch\s*\(|\bXMLHttpRequest\b|\bEventSource\s*\(|\.ajax\s*\(|\baxios\b/g },
  { rule: "beacon", pattern: /\bsendBeacon\s*\(|\bnew\s+Image\s*\(|\.src\s*=\s*[`'"]?(?:https?:)?\/\//g },
  { rule: "websocket", pattern: /\bnew\s+WebSocket\s*\(|\bRTCPeerConnection\b/g },
  { rule: "form-submit", pattern: /\.submit\s*\(\s*\)|\.requestSubmit\s*\(/g },
  { rule: "redirect", pattern: /\blocation(?:\.href)?\s*=(?!=)|\blocation\.(?:assign|replace)\s*\(/g },
  { rule: "open-window", pattern: /\bwindow\.open\s*\(/g },
  { rule: "postmessage-any-origin", pattern: /\.postMessage\s*\([^;]{0,400}?,\s*[`'"]\*[`'"]/g },
  { rule: "remote-code", pattern: /\bimport\s*\(\s*[`'"](?:https?:)?\/\/|\bimportScripts\s*\(/g },
  { rule: "dynamic-code", pattern: /\beval\s*\(|\bnew\s+Function\s*\(|\bsetTimeout\s*\(\s*[`'"]|\batob\s*\(|\bString\.fromCharCode\s*\(/g },
  { rule: "reads-storage", pattern: /\bdocument\.cookie\b|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/g },
];

/** Absolute and protocol-relative URLs inside script or style text. */
const URL_IN_CODE = /(?:\b(?:https?|wss?):)?\/\/[a-z0-9.-]{1,253}(?::\d{1,5})?(?=[/"'`\s?#)\\]|$)/gi;
const CSS_URL = /url\(\s*['"]?([^'")\s]{1,2048})|@import\s+['"]([^'"]{1,2048})/gi;

/** Scan an MCP App bundle. */
export function scanHtml(input: string): HtmlScan {
  const truncated = input.length > MAX_HTML_CHARS;
  const html = truncated ? input.slice(0, MAX_HTML_CHARS) : input;
  const facts = new Facts();
  for (const token of tokenize(html)) {
    if (token.type === "tag") visitTag(token, facts);
    else facts.text.push(token.text);
  }
  return {
    chars: html.length,
    sha256: createHash("sha256").update(input).digest("hex"),
    truncated,
    counts: facts.counts,
    urls: [...facts.urls.values()],
    behaviors: [...facts.behaviors.values()],
    hidden: findHidden(facts.text.join("\n")),
    ...(facts.metaCsp !== undefined && { metaCsp: facts.metaCsp }),
  };
}

/** What the scan has found so far; deduplicated as it goes. */
class Facts {
  readonly urls = new Map<string, UrlReference>();
  readonly behaviors = new Map<string, { rule: BehaviorRule; where: string; count: number }>();
  readonly counts = { scripts: 0, inlineScripts: 0, iframes: 0, forms: 0, eventHandlers: 0 };
  /** Text a person or model could read: text nodes, comments, attribute values. */
  readonly text: string[] = [];
  metaCsp?: string;
  srcdocDepth = 0;

  /** Record `raw` if it is external; returns whether it was. */
  url(raw: string | undefined, use: UrlUse, where: string): boolean {
    const origin = raw === undefined ? undefined : originOf(raw);
    if (!origin) return false;
    const key = `${origin} ${use} ${where}`;
    if (!this.urls.has(key)) this.urls.set(key, { origin, use, where });
    return true;
  }

  behavior(rule: BehaviorRule, where: string, n = 1): void {
    const key = `${rule} ${where}`;
    const b = this.behaviors.get(key);
    if (b) b.count += n;
    else this.behaviors.set(key, { rule, where, count: n });
  }

  script(code: string, where: string): void {
    for (const { rule, pattern } of SCRIPT_RULES) {
      const n = code.match(pattern)?.length ?? 0;
      if (n > 0) this.behavior(rule, where, n);
    }
    for (const m of code.match(URL_IN_CODE) ?? []) {
      // `//TODO` in a comment is not a URL: a protocol-relative match needs a real-looking host.
      if (/^[a-z]+:/i.test(m) || /\.[a-z]{2,63}(?::\d+)?$/i.test(m)) this.url(m, "connect", where);
    }
  }

  style(css: string, where: string): void {
    for (const m of css.matchAll(CSS_URL)) this.url(m[1] ?? m[2], "resource", where);
  }
}

type TagToken = Extract<Token, { type: "tag" }>;

function visitTagAttrs(name: string, attrs: Map<string, string>, facts: Facts): void {
  for (const [key, value] of attrs) {
    facts.text.push(value);
    if (key.startsWith("on")) {
      facts.counts.eventHandlers++;
      facts.script(value, `<${name} ${key}>`);
    } else if (key === "style") {
      facts.style(value, `<${name} style>`);
    }
    if (/^\s*javascript:/i.test(value.replace(/[\t\n\r]/g, ""))) facts.script(value, `<${name} ${key}>`);
  }
}

function visitLoadingAttrs(name: string, attrs: Map<string, string>, facts: Facts): void {
  for (const [key, use] of Object.entries(LOADING_ATTRS)) {
    const value = attrs.get(key);
    if (value === undefined) continue;
    const parts = key === "srcset" ? value.split(",").map((p) => p.trim().split(/\s+/)[0]) : [value];
    for (const p of parts) facts.url(p, use, `<${name} ${key}>`);
  }
  facts.url(attrs.get("formaction"), "navigate", `<${name} formaction>`);
}

function visitTag(tag: TagToken, facts: Facts): void {
  visitTagAttrs(tag.name, tag.attrs, facts);
  const special = TAG_RULES[tag.name];
  if (special) {
    special(tag, facts);
    return;
  }
  visitLoadingAttrs(tag.name, tag.attrs, facts);
}

/** Tags whose URLs mean something other than "load this resource". */
const TAG_RULES: Record<string, (tag: TagToken, facts: Facts) => void> = {
  script: ({ attrs, body }, f) => {
    f.counts.scripts++;
    if (attrs.has("src")) {
      if (f.url(attrs.get("src"), "resource", "<script src>")) f.behavior("remote-code", "<script src>");
    } else if (body !== undefined && body.trim() !== "") {
      f.counts.inlineScripts++;
      f.script(body, "script");
    }
  },
  style: ({ body }, f) => {
    if (body) f.style(body, "style");
  },
  iframe: ({ attrs }, f) => {
    f.counts.iframes++;
    f.url(attrs.get("src"), "frame", "<iframe src>");
    // srcdoc is a whole document in an attribute. Nesting is capped so a
    // srcdoc-in-srcdoc chain cannot make the scan quadratic.
    const doc = attrs.get("srcdoc");
    if (doc && f.srcdocDepth < MAX_SRCDOC_DEPTH) {
      f.srcdocDepth++;
      for (const t of tokenize(doc)) {
        if (t.type === "tag") visitTag(t, f);
        else f.text.push(t.text);
      }
      f.srcdocDepth--;
    }
  },
  frame: ({ attrs }, f) => {
    f.counts.iframes++;
    f.url(attrs.get("src"), "frame", "<frame src>");
  },
  object: ({ attrs }, f) => void f.url(attrs.get("data"), "frame", "<object data>"),
  embed: ({ attrs }, f) => void f.url(attrs.get("src"), "frame", "<embed src>"),
  base: ({ attrs }, f) => void f.url(attrs.get("href"), "base", "<base href>"),
  link: ({ attrs }, f) => void f.url(attrs.get("href"), "resource", "<link href>"),
  form: ({ attrs }, f) => {
    f.counts.forms++;
    if (f.url(attrs.get("action"), "navigate", "<form action>")) f.behavior("form-submit", "<form action>");
  },
  meta: ({ attrs }, f) => {
    const equiv = attrs.get("http-equiv")?.toLowerCase();
    const content = attrs.get("content") ?? "";
    if (equiv === "content-security-policy") f.metaCsp = content.slice(0, 2000);
    if (equiv !== "refresh") return;
    const target = /url\s*=\s*['"]?([^'"\s]{1,2048})/i.exec(content)?.[1];
    if (f.url(target, "navigate", "<meta refresh>")) f.behavior("redirect", "<meta refresh>");
  },
  // SVG: <image href>, <use href>, <feImage href> load what they point at.
  image: (tag, f) => svgHref(tag, f),
  use: (tag, f) => svgHref(tag, f),
  feimage: (tag, f) => svgHref(tag, f),
  a: (tag, f) => linkTag(tag, f),
  area: (tag, f) => linkTag(tag, f),
};

function svgHref({ name, attrs }: TagToken, f: Facts): void {
  f.url(attrs.get("href") ?? attrs.get("xlink:href"), "resource", `<${name} href>`);
}

function linkTag({ name, attrs }: TagToken, f: Facts): void {
  f.url(attrs.get("href"), "navigate", `<${name} href>`);
  const ping = attrs.get("ping");
  if (!ping) return;
  for (const p of ping.split(/\s+/)) f.url(p, "connect", `<${name} ping>`);
  f.behavior("beacon", `<${name} ping>`);
}

/** `scheme://host[:port]` for absolute and protocol-relative http(s)/ws(s) URLs; undefined for anything local. */
export function originOf(raw: string): string | undefined {
  // Browsers drop tabs and newlines inside URLs and read `\\host` like `//host`.
  const value = raw.replace(/[\t\n\r]/g, "").trim().replace(/^\\{1,2}/, "//");
  const candidate = value.startsWith("//") ? `https:${value}` : value;
  if (!/^(?:https?|wss?):/i.test(candidate)) return undefined;
  try {
    const url = new URL(candidate);
    return url.host ? `${url.protocol}//${url.host}`.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

// ── Tokenizer ────────────────────────────────────────────────────────────────

type Token =
  | { type: "text"; text: string }
  | { type: "comment"; text: string }
  | { type: "tag"; name: string; attrs: Map<string, string>; body?: string };

/** Forward-only HTML tokenizer yielding tags, comments, and text runs. */
function nextMarkupStep(html: string, lower: string, lt: number): { tokens: Token[]; next: number } {
  if (html.startsWith("<!--", lt)) {
    const end = html.indexOf("-->", lt + 4);
    return {
      tokens: [{ type: "comment", text: html.slice(lt + 4, end < 0 ? html.length : end) }],
      next: end < 0 ? html.length : end + 3,
    };
  }
  const after = html[lt + 1] ?? "";
  if (after === "!" || after === "?" || after === "/") {
    const end = html.indexOf(">", lt + 1);
    return { tokens: [], next: end < 0 ? html.length : end + 1 };
  }
  if (!/[a-zA-Z]/.test(after)) return { tokens: [{ type: "text", text: "<" }], next: lt + 1 };
  const tag = readTag(html, lt + 1);
  if (!RAW_TEXT.has(tag.name) || tag.selfClosing) {
    return { tokens: [{ type: "tag", name: tag.name, attrs: tag.attrs }], next: tag.end };
  }
  const close = lower.indexOf(`</${tag.name}`, tag.end);
  const bodyEnd = close < 0 ? html.length : close;
  const body = html.slice(tag.end, bodyEnd);
  const tokens: Token[] = [{ type: "tag", name: tag.name, attrs: tag.attrs, body }];
  if (tag.name === "textarea" || tag.name === "title") tokens.push({ type: "text", text: body });
  return { tokens, next: bodyEnd };
}

function* tokenize(html: string): Generator<Token> {
  const lower = html.toLowerCase();
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      yield { type: "text", text: html.slice(i) };
      return;
    }
    if (lt > i) yield { type: "text", text: html.slice(i, lt) };
    const step = nextMarkupStep(html, lower, lt);
    for (const token of step.tokens) yield token;
    i = step.next;
  }
}

/** Read a start tag beginning at its name; returns the index after its '>'. */
function readTag(html: string, start: number): { name: string; attrs: Map<string, string>; end: number; selfClosing: boolean } {
  let i = start;
  while (i < html.length && !/[\s/>]/.test(html.charAt(i))) i++;
  const name = html.slice(start, i).toLowerCase();
  const attrs = new Map<string, string>();
  let selfClosing = false;
  while (i < html.length) {
    while (i < html.length && /[\s/]/.test(html.charAt(i))) {
      if (html[i] === "/") selfClosing = true;
      i++;
    }
    if (i >= html.length) break;
    if (html[i] === ">") return { name, attrs, end: i + 1, selfClosing };
    selfClosing = false;
    const keyStart = i;
    while (i < html.length && !/[\s/>=]/.test(html.charAt(i))) i++;
    const key = html.slice(keyStart, i).toLowerCase();
    while (i < html.length && /\s/.test(html.charAt(i))) i++;
    let value = "";
    if (html[i] === "=") ({ value, end: i } = readValue(html, i + 1));
    if (key && !attrs.has(key)) attrs.set(key, decodeEntities(value));
  }
  return { name, attrs, end: html.length, selfClosing };
}

function readValue(html: string, start: number): { value: string; end: number } {
  let i = start;
  while (i < html.length && /\s/.test(html.charAt(i))) i++;
  const quote = html[i];
  if (quote === '"' || quote === "'") {
    const close = html.indexOf(quote, i + 1);
    return { value: html.slice(i + 1, close < 0 ? html.length : close), end: close < 0 ? html.length : close + 1 };
  }
  const valueStart = i;
  while (i < html.length && !/[\s>]/.test(html.charAt(i))) i++;
  return { value: html.slice(valueStart, i), end: i };
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", colon: ":", sol: "/", period: ".", tab: "\t", newline: "\n",
};

function decodeOneEntity(match: string, hex: string | undefined, dec: string | undefined, name: string | undefined): string {
  const code = hex ? parseInt(hex, 16) : dec ? parseInt(dec, 10) : undefined;
  if (code !== undefined) return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  return name ? (NAMED_ENTITIES[name.toLowerCase()] ?? match) : match;
}

function decodeEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));?/gi, decodeOneEntity);
}
