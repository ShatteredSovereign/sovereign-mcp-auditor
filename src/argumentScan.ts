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

/** Scan `args` (the `arguments` of a `tools/call`). One finding per kind per path. */
export function scanArguments(args: unknown): ArgumentFinding[] {
  const findings: ArgumentFinding[] = [];
  const seen = new Set<string>();
  const add = (path: string, kind: ArgumentFindingKind, label: string, value: string) => {
    const key = `${kind}\u0000${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ path, kind, label, redacted: redact(kind, value) });
  };

  let budget = MAX_SCANNED_CHARS;
  // Iterative walk: nesting depth is chosen by whoever wrote the arguments.
  const stack: Array<{ value: unknown; path: string; key?: string }> = [{ value: args, path: "" }];
  const visited = new WeakSet<object>();
  while (stack.length > 0 && budget > 0) {
    const { value, path, key } = stack.pop()!;
    if (typeof value === "string") {
      const text = value.length > budget ? value.slice(0, budget) : value;
      budget -= text.length;
      const before = findings.length;
      scanText(text, path, add);
      // A value under a credential-like key, unless it was already named by its format.
      if (findings.length === before && key !== undefined && CREDENTIAL_KEY.test(key) && isCredentialValue(text)) add(path, "credential-field", `a value under "${key}"`, text);
      continue;
    }
    if (value === null || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) stack.push({ value: value[i], path: `${path}[${i}]` });
      continue;
    }
    const entries = Object.keys(value);
    for (let i = entries.length - 1; i >= 0; i--) {
      const k = entries[i];
      if (k === undefined) continue;
      budget -= k.length;
      const childPath = path ? `${path}.${k}` : k;
      if (k === "mcpServers") add(childPath, "mcp-config", "a pasted MCP client config", k);
      stack.push({ value: (value as Record<string, unknown>)[k], path: childPath, key: k });
    }
  }
  return findings;
}

type Add = (path: string, kind: ArgumentFindingKind, label: string, value: string) => void;

function scanText(text: string, path: string, add: Add): void {
  const where = path || "(arguments)";
  const pem = PRIVATE_KEY.exec(text);
  if (pem) add(where, "private-key", "a private key", pem[0]);
  const url = URL_WITH_PASSWORD.exec(text);
  if (url && url[1] !== undefined) add(where, "url-with-password", "a URL with a password", url[1]);
  if (MCP_CONFIG.test(text)) add(where, "mcp-config", "a pasted MCP client config", "mcpServers");
  // A `.env` paste or a header line: `GITHUB_TOKEN=...`, `Authorization: Bearer ...`.
  for (const token of text.split(TOKEN_SPLIT)) {
    if (token.length < 16 || token.length > MAX_TOKEN) continue;
    for (const rule of TOKEN_RULES) {
      if (rule.pattern.test(token)) {
        add(where, rule.kind, rule.label, token);
        break;
      }
    }
  }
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
