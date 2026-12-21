/**
 * @file valueEntropy.ts
 * @description Distinguishes real hardcoded credentials from identifier-like
 * strings (environment variable names, HTTP header names, error codes, kebab
 * feature flags, paths and placeholders) that happen to be assigned to a
 * variable whose name contains "token", "secret" or "key".
 *
 * All checks run in O(n) time on the matched literal with no backtracking.
 */

/** ALL_CAPS_SNAKE_CASE environment variable or constant name (e.g. MCP_REQUIRE_TOKEN). */
const ENV_VAR_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** lower_snake_case error code or identifier (e.g. invalid_oauth_token). */
const SNAKE_IDENTIFIER = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** Title-Case hyphenated HTTP header name (e.g. X-DevTools-Auth-Token). */
const HTTP_HEADER_NAME = /^(?:[A-Z][A-Za-z0-9]*-)+[A-Z][A-Za-z0-9]*$/;

/** Lowercase kebab-case slug or dated feature flag (e.g. dynamic-highlights-2026-08-28). */
const KEBAB_SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){2,}$/;

/** Standard UUID (8-4-4-4-12 hex): high-entropy enough to treat as a real key/token. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** File paths and URLs are never raw secret literals. */
const PATH_OR_URL = /^(?:https?:\/\/|\.{0,2}\/)/i;

/** Common non-secret placeholder markers. */
const PLACEHOLDER_TERMS = [
  "your_api_key",
  "your-api-key",
  "your_secret",
  "your-secret",
  "your_token",
  "your-token",
  "replace_with",
  "replace-with",
  "placeholder",
  "changeme",
  "example_key",
  "example-key",
  "example_token",
  "example-token",
  "example_secret",
  "example-secret",
  "insert_key",
  "insert-key",
];

/** Minimum Shannon entropy (bits per char) for a generic assigned literal to count as a secret. */
const MIN_ENTROPY = 3.0;
const MIN_DISTINCT_CHARS = 8;

/** Shannon entropy in bits per character, O(n). */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Count how many distinct character classes (lower, upper, digit, symbol) appear in `value`. */
function characterClassCount(value: string): number {
  let lower = 0;
  let upper = 0;
  let digit = 0;
  let symbol = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 97 && code <= 122) lower = 1;
    else if (code >= 65 && code <= 90) upper = 1;
    else if (code >= 48 && code <= 57) digit = 1;
    else if (code === 43 || code === 47 || code === 61) symbol = 1; // + / =
  }
  return lower + upper + digit + symbol;
}

/** True when `value` has the shape of a real secret rather than an env var, header, error code or slug. */
export function looksLikeHardcodedSecret(value: string): boolean {
  if (value.length < 16) return false;
  if (PATH_OR_URL.test(value)) return false;

  const lower = value.toLowerCase();
  for (const term of PLACEHOLDER_TERMS) {
    if (lower.includes(term)) return false;
  }

  // UUIDs match KEBAB_SLUG when all-lowercase; allow them before rejecting kebab slugs.
  if (UUID_SHAPE.test(value)) return true;

  if (ENV_VAR_NAME.test(value)) return false;
  if (SNAKE_IDENTIFIER.test(value)) return false;
  if (HTTP_HEADER_NAME.test(value)) return false;
  if (KEBAB_SLUG.test(value)) return false;

  if (characterClassCount(value) < 2) return false;
  if (new Set(value).size < MIN_DISTINCT_CHARS) return false;
  return shannonEntropy(value) >= MIN_ENTROPY;
}
