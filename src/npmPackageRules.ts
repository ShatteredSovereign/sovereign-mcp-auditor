/**
 * @file npmPackageRules.ts
 * @description What the npm tarball (`npm pack`) must and must not contain.
 *
 * The npm package is the command-line scanner, run as `npx sovereign-mcp-auditor`.
 * Before `.npmignore` existed, `npm pack` fell back to `.gitignore`, which
 * excludes `out/`: the tarball held the sources and tests and no CLI at all.
 * `scripts/check-npm-package.mjs` feeds the real tarball listing and manifest
 * through {@link checkNpmPackage}; the .vsix has its own rules (packagingRules.ts).
 */

import { FORBIDDEN_RULES, type ForbiddenRule } from "./packagingRules";

/** Files the CLI needs at run time, besides the package's metadata. */
export const NPM_REQUIRED_FILES: readonly string[] = [
  "package.json",
  "README.md",
  "LICENSE",
  "out/cli.js",
  "out/cliArgs.js",
  "out/sarif.js",
  "out/scan.js",
  "out/scanReport.js",
  // The source scan runs in a worker thread loaded from its own file.
  "out/scanWorker.js",
  "out/sourceScanner.js",
  "out/staticRules.js",
];

/** Forbidden in the tarball on top of the .vsix rules: repo-only folders and compiled by-products. */
const EXTRA_FORBIDDEN_RULES: readonly ForbiddenRule[] = [
  { pattern: /^(src|test|docs|media|\.github|\.vscode|\.vscode-test)\//, reason: "repository-only folder" },
  { pattern: /\.d\.ts$/, reason: "type declarations" },
  { pattern: /(^|\/)(npmPackageRules|packagingRules)\./, reason: "packaging rules" },
  { pattern: /^(action\.yml|\.npmignore|\.vscodeignore|eslint\.config\.\w+|tsconfig\.json|vitest\.config\.\w+)$/, reason: "repository tooling" },
];

export const NPM_FORBIDDEN_RULES: readonly ForbiddenRule[] = [...FORBIDDEN_RULES, ...EXTRA_FORBIDDEN_RULES];

/** Metadata and file list of a packed npm tarball for release verification. */
export interface NpmPackage {
  /** Paths in the tarball, relative to its root (npm's own `package/` prefix removed). */
  readonly files: readonly string[];
  /** The `package.json` that ships. */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** The first line of the file `bin` points at, as it is in the tarball. */
  readonly binFirstLine?: string;
}

const RUNTIME_DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies", "bundledDependencies", "bundleDependencies"];

/** The command name the README and the GitHub Action invoke. */
export const BIN_NAME = "sovereign-mcp-auditor";

function checkManifest(pkg: NpmPackage, files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const field of RUNTIME_DEPENDENCY_FIELDS) {
    const value = pkg.manifest[field];
    if (value !== undefined && Object.keys(value as object).length > 0) problems.push(`runtime dependencies are not allowed (${field})`);
  }
  const bin = pkg.manifest.bin as Record<string, string> | undefined;
  const target = bin?.[BIN_NAME]?.replace(/^\.\//, "");
  if (!target) return [...problems, `package.json has no bin entry named ${BIN_NAME}`];
  if (!files.includes(target)) problems.push(`bin target is not in the package: ${target}`);
  // A CRLF after the shebang makes Linux look for an interpreter named "node\r".
  if (pkg.binFirstLine !== "#!/usr/bin/env node") problems.push(`bin file must start with exactly '#!/usr/bin/env node' (LF line ending), found ${JSON.stringify(pkg.binFirstLine ?? "")}`);
  return problems;
}

/**
 * Check what `npm pack` would publish.
 *
 * @returns one human-readable problem per violation; empty when the package is fine
 */
function forbiddenProblems(file: string): string[] {
  return NPM_FORBIDDEN_RULES.filter((r) => r.pattern.test(file)).map((r) => `forbidden file: ${file} (${r.reason})`);
}

/** Validate an npm package tarball's metadata and file list against release rules. */
export function checkNpmPackage(pkg: NpmPackage): string[] {
  const files = pkg.files.map((f) => f.trim().replace(/\\/g, "/").replace(/^package\//, "")).filter(Boolean);
  const missing = NPM_REQUIRED_FILES.filter((req) => !files.includes(req)).map((req) => `missing required file: ${req}`);
  const forbidden = files.flatMap(forbiddenProblems);
  return [...missing, ...forbidden, ...checkManifest(pkg, files)];
}
