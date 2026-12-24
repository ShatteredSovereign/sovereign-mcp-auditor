/**
 * @file packagingRules.ts
 * @description What may and may not ship in the .vsix.
 *
 * The 0.1.0 package shipped without the proxy script (so monitoring could never
 * start) and with a deployment note that contained a private key. These rules
 * make both mistakes fail the build: `scripts/check-package.mjs` feeds the file
 * list from `vsce ls` through {@link checkPackageFiles}.
 */

/** Files that must be in the package for the extension to work. */
export const REQUIRED_FILES: readonly string[] = [
  "package.json",
  "README.md",
  "LICENSE",
  "media/icon.png",
  "out/extension.js",
  // Report a Bug or Request a Feature: the extension drafts the report in-process.
  "out/feedback.js",
  "out/reportIssue.js",
  // The source scan runs in a worker thread loaded from its own file.
  "out/scanWorker.js",
  "out/sourceScanner.js",
  "out/staticRules.js",
  // The inspector panel's page, loaded from disk at run time.
  "out/panelHtml.js",
  "media/panel/panel.html",
  "media/panel/panel.css",
  "media/panel/panel.js",
  "src/mcpProxy.js",
  "src/proxySpawn.js",
  "src/proxyArgs.js",
  "src/jsonRpcFraming.js",
  "src/rpcRouter.js",
  "src/proxyExit.js",
];

/** A pattern that must never match a packaged file, and why. */
export interface ForbiddenRule {
  readonly pattern: RegExp;
  readonly reason: string;
}

/** Patterns that must never match a packaged file. */
export const FORBIDDEN_RULES: readonly ForbiddenRule[] = [
  { pattern: /(^|\/)\.env(\.|$)/i, reason: "environment file" },
  { pattern: /\.(pem|key|p12|pfx)$/i, reason: "key material" },
  { pattern: /(^|\/)(id_rsa|id_ed25519)/i, reason: "SSH key" },
  { pattern: /(secret|credential|private)/i, reason: "secret-looking file name" },
  { pattern: /(^|\/)(deploy|scripts|worker)\//i, reason: "deployment or tooling directory" },
  { pattern: /DEPLOY\.md$/i, reason: "deployment notes" },
  { pattern: /(^|\/)node_modules\//, reason: "dependencies must not be bundled" },
  { pattern: /\.map$/, reason: "source map" },
  { pattern: /\.test\.(ts|js)$/, reason: "test file" },
  { pattern: /(^|\/)(testSupport|integrationHarness|testVscode)\./, reason: "test helper" },
  { pattern: /^src\/.*\.ts$/, reason: "TypeScript source" },
  { pattern: /\.vsix$/, reason: "nested package" },
  { pattern: /(^|\/)package-lock\.json$/, reason: "lockfile" },
];

/**
 * Check a packaged file list against {@link REQUIRED_FILES} and {@link FORBIDDEN_RULES}.
 *
 * @param files paths relative to the extension root, as printed by `vsce ls`
 * @returns one human-readable problem per violation; empty when the package is fine
 */
function forbiddenPackageHits(file: string): string[] {
  return FORBIDDEN_RULES.filter((r) => r.pattern.test(file)).map((r) => `forbidden file: ${file} (${r.reason})`);
}

/** Validate the VSIX package file list against extension packaging rules. */
export function checkPackageFiles(files: readonly string[]): string[] {
  const normalized = files.map((f) => f.trim().replace(/\\/g, "/").replace(/^extension\//, "")).filter(Boolean);
  const missing = REQUIRED_FILES.filter((req) => !normalized.includes(req)).map((req) => `missing required file: ${req}`);
  return [...missing, ...normalized.flatMap(forbiddenPackageHits)];
}
