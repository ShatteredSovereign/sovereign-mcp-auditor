/**
 * @file argumentScan.ts
 * @description Finds credentials in the arguments a client sends with
 * `tools/call`: a model can be talked into pasting a key, a `.env` file or an
 * MCP config (with its tokens) into an argument bound for another server.
 *
 * Interface: {@link scanArguments} takes any JSON value and returns findings.
 * It never throws, never returns the credential itself (only a redacted hint),
 * and runs in time linear in the size of the input:
 * - text is split once into tokens and each token pattern is anchored to a
 *   whole token, so no pattern can rescan the same characters from many
 *   starting points (the usual way secret regexes go quadratic);
 * - the only unanchored patterns have short, bounded quantifiers;
 * - at most {@link MAX_SCANNED_CHARS} of text is read per call.
 *
 * These are format checks. A credential without a known shape (a plain
 * password in a free-text field) is only found when its key says what it is.
 */

export type ArgumentFindingKind =
  | "private-key"
  | "aws-access-key"
  | "github-token"
  | "gitlab-token"
  | "slack-token"
  | "ai-api-key"
  | "google-api-key"
  | "npm-token"
  | "jwt"
  | "url-with-password"
  | "credential-field"
  | "mcp-config";

/** A credential-like value detected inside a tool call's arguments. */
export interface ArgumentFinding {
  /** Where in the arguments, e.g. `config.headers.Authorization`. */
  readonly path: string;
  readonly kind: ArgumentFindingKind;
  /** Human label, e.g. "a GitHub token". */
  readonly label: string;
  /** Safe to show: a short prefix and the length, never the credential. */
  readonly redacted: string;
}

export const MAX_SCANNED_CHARS = 2_000_000;

/** Whole-token formats. Tokens are maximal runs of {@link TOKEN_CHARS}. */
const TOKEN_RULES: ReadonlyArray<{ kind: ArgumentFindingKind; label: string; pattern: RegExp }> = [
  { kind: "aws-access-key", label: "an AWS access key ID", pattern: /^(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}$/ },
  { kind: "github-token", label: "a GitHub token", pattern: /^(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})$/ },
  { kind: "gitlab-token", label: "a GitLab token", pattern: /^glpat-[A-Za-z0-9_-]{20,255}$/ },
  { kind: "slack-token", label: "a Slack token", pattern: /^xox[abposr]-[A-Za-z0-9-]{10,255}$/ },
  { kind: "ai-api-key", label: "an AI provider API key", pattern: /^sk-(?:proj-|ant-(?:api|admin)\d\d-|or-v1-)?[A-Za-z0-9_-]{20,255}$/ },
  { kind: "ai-api-key", label: "an AI provider API key", pattern: /^xai-[A-Za-z0-9]{40,255}$/ },
  { kind: "google-api-key", label: "a Google API key", pattern: /^AIza[0-9A-Za-z_-]{35}$/ },
  { kind: "npm-token", label: "an npm token", pattern: /^npm_[A-Za-z0-9]{36}$/ },
  { kind: "jwt", label: "a JSON Web Token", pattern: /^eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/ },
];

/** Characters a token can contain. Everything else separates tokens. */
const TOKEN_SPLIT = /[^A-Za-z0-9_.-]+/;
/** Tokens longer than this are not credentials of any format above. */
const MAX_TOKEN = 8192;

/** `-----BEGIN RSA PRIVATE KEY-----`, `-----BEGIN OPENSSH PRIVATE KEY-----`, ... (bounded). guardrails:allow (examples, not keys) */
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]{1,16} ){0,3}PRIVATE KEY(?: BLOCK)?-----/;
/** `scheme://user:password@host`; every quantifier is bounded. */
const URL_WITH_PASSWORD = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{1,128}:([^\s/@]{3,256})@/i;
/** Keys that name a credential; the value is then reported whatever its shape. */
const CREDENTIAL_KEY = /^(?:x[-_])?(?:pass(?:word|wd|phrase)?|secret|client[-_]?secret|api[-_]?key|apikey|access[-_]?token|auth[-_]?token|refresh[-_]?token|bearer|token|authorization|private[-_]?key|session[-_]?(?:id|token)|cookie)$/i;
/** Values that are clearly not a real credential. */
const PLACEHOLDER = /^(?:\*+|x+|\.+|<[^>]*>|\$\{[^}]*\}|\$[A-Z_][A-Z0-9_]*|changeme|password|secret|token|null|none|undefined|redacted|example|test|true|false)$/i;
/** A pasted MCP client config (its `env` blocks usually hold tokens). */
const MCP_CONFIG = /"mcpServers"\s*:/;

interface ArgStackItem {
  value: unknown;
  path: string;
  key?: string;
}

interface ArgScanState {
  findings: ArgumentFinding[];
  seen: Set<string>;
  budget: number;
  stack: ArgStackItem[];
  visited: WeakSet<object>;
}

function recordArgFinding(state: ArgScanState, hit: { path: string; kind: ArgumentFindingKind; label: string; value: string }): void {
  const key = `${hit.kind}\u0000${hit.path}`;
  if (state.seen.has(key)) return;
  state.seen.add(key);
  state.findings.push({ path: hit.path, kind: hit.kind, label: hit.label, redacted: redact(hit.kind, hit.value) });
}

function scanStringArg(state: ArgScanState, value: string, path: string, key?: string): void {
  const text = value.length > state.budget ? value.slice(0, state.budget) : value;
  state.budget -= text.length;
  const before = state.findings.length;
  scanText(text, path, (p, kind, label, v) => recordArgFinding(state, { path: p, kind, label, value: v }));
  if (state.findings.length === before && key !== undefined && CREDENTIAL_KEY.test(key) && isCredentialValue(text)) {
    recordArgFinding(state, { path, kind: "credential-field", label: `a value under "${key}"`, value: text });
  }
}

function enqueueRecordKeys(state: ArgScanState, record: Record<string, unknown>, path: string): void {
  const entries = Object.keys(record);
  for (let i = entries.length - 1; i >= 0; i--) {
    const k = entries[i];
    if (k === undefined) continue;
    state.budget -= k.length;
    const childPath = path ? `${path}.${k}` : k;
    if (k === "mcpServers") recordArgFinding(state, { path: childPath, kind: "mcp-config", label: "a pasted MCP client config", value: k });
    state.stack.push({ value: record[k], path: childPath, key: k });
  }
}

function enqueueObjectChildren(state: ArgScanState, value: object, path: string): void {
  if (state.visited.has(value)) return;
  state.visited.add(value);
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) state.stack.push({ value: value[i], path: `${path}[${i}]` });
    return;
  }
  enqueueRecordKeys(state, value as Record<string, unknown>, path);
}

/** Scan `args` (the `arguments` of a `tools/call`). One finding per kind per path. */
export function scanArguments(args: unknown): ArgumentFinding[] {
  const state: ArgScanState = {
    findings: [],
    seen: new Set<string>(),
    budget: MAX_SCANNED_CHARS,
    stack: [{ value: args, path: "" }],
    visited: new WeakSet<object>(),
  };
  while (state.stack.length > 0 && state.budget > 0) {
    const item = state.stack.pop();
    if (!item) break;
    if (typeof item.value === "string") scanStringArg(state, item.value, item.path, item.key);
    else if (item.value !== null && typeof item.value === "object") enqueueObjectChildren(state, item.value, item.path);
  }
  return state.findings;
}

type Add = (path: string, kind: ArgumentFindingKind, label: string, value: string) => void;

function matchTokenRule(token: string, where: string, add: Add): void {
  if (token.length < 16 || token.length > MAX_TOKEN) return;
  const hit = TOKEN_RULES.find((rule) => rule.pattern.test(token));
  if (hit) add(where, hit.kind, hit.label, token);
}

function scanText(text: string, path: string, add: Add): void {
  const where = path || "(arguments)";
  const pem = PRIVATE_KEY.exec(text);
  if (pem) add(where, "private-key", "a private key", pem[0]);
  const url = URL_WITH_PASSWORD.exec(text);
  if (url?.[1] !== undefined) add(where, "url-with-password", "a URL with a password", url[1]);
  if (MCP_CONFIG.test(text)) add(where, "mcp-config", "a pasted MCP client config", "mcpServers");
  for (const token of text.split(TOKEN_SPLIT)) matchTokenRule(token, where, add);
}

function isCredentialValue(value: string): boolean {
  const v = value.trim().replace(/^(?:bearer|basic|token)\s+/i, "");
  return v.length >= 8 && !/\s/.test(v) && !PLACEHOLDER.test(v);
}

/** Enough to recognise which credential it was, not enough to use it. */
function redact(kind: ArgumentFindingKind, value: string): string {
  if (kind === "mcp-config") return "\"mcpServers\": …";
  if (kind === "private-key") return value;
  // Known formats keep their public prefix (`ghp_`, `AKIA`); free-form values keep nothing.
  const keep = kind === "credential-field" || kind === "url-with-password" ? 0 : 4;
  return `${value.slice(0, keep)}… (${value.length} characters)`;
}
