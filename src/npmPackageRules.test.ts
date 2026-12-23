import { describe, expect, it } from "vitest";
import { BIN_NAME, checkNpmPackage, NPM_REQUIRED_FILES, type NpmPackage } from "./npmPackageRules";

const good = (): NpmPackage => ({
  files: [...NPM_REQUIRED_FILES, "CHANGELOG.md", "out/configFile.js", "out/staticAnalyzer.js"],
  manifest: { name: "sovereign-mcp-auditor", bin: { [BIN_NAME]: "./out/cli.js" }, devDependencies: { vitest: "^5" } },
  binFirstLine: "#!/usr/bin/env node",
});

describe("checkNpmPackage", () => {
  it("accepts a complete, clean package", () => {
    expect(checkNpmPackage(good())).toEqual([]);
  });

  it("accepts npm's package/ prefix and Windows separators", () => {
    const pkg = good();
    expect(checkNpmPackage({ ...pkg, files: pkg.files.map((f) => `package\\${f.replace(/\//g, "\\")}`) })).toEqual([]);
  });

  it("fails when the CLI is missing - what .gitignore's out/ rule would have produced", () => {
    const pkg = good();
    const problems = checkNpmPackage({ ...pkg, files: pkg.files.filter((f) => !f.startsWith("out/")) });
    expect(problems).toContain("missing required file: out/cli.js");
    expect(problems).toContain("missing required file: out/scanWorker.js");
    expect(problems).toContain("bin target is not in the package: out/cli.js");
  });

  it.each([
    ["src/cli.ts", "repository-only folder"],
    ["test/fixtures/poisoned-server.js", "repository-only folder"],
    ["docs/demo.gif", "repository-only folder"],
    ["media/icon.png", "repository-only folder"],
    ["out/cli.test.js", "test file"],
    ["out/cli.js.map", "source map"],
    ["out/cli.d.ts", "type declarations"],
    ["out/testSupport.js", "test helper"],
    ["out/packagingRules.js", "packaging rules"],
    ["out/npmPackageRules.js", "packaging rules"],
    ["action.yml", "repository tooling"],
    [".npmignore", "repository tooling"],
    [".env", "environment file"],
    ["keys/a.pem", "key material"],
    ["node_modules/x/index.js", "dependencies must not be bundled"],
    ["package-lock.json", "lockfile"],
    ["sovereign-mcp-auditor-0.1.8.vsix", "nested package"],
  ])("rejects %s", (file, reason) => {
    expect(checkNpmPackage({ ...good(), files: [...good().files, file] })).toContain(`forbidden file: ${file} (${reason})`);
  });

  it.each(["dependencies", "optionalDependencies", "peerDependencies"])("rejects any %s: the package has none at run time", (field) => {
    const pkg = good();
    expect(checkNpmPackage({ ...pkg, manifest: { ...pkg.manifest, [field]: { left: "1" } } })).toEqual([`runtime dependencies are not allowed (${field})`]);
    expect(checkNpmPackage({ ...pkg, manifest: { ...pkg.manifest, [field]: {} } })).toEqual([]);
  });

  it("rejects a missing bin entry and a shebang that is wrong or has a CRLF", () => {
    const pkg = good();
    expect(checkNpmPackage({ ...pkg, manifest: { name: "x" } })).toEqual(["package.json has no bin entry named sovereign-mcp-auditor"]);
    expect(checkNpmPackage({ ...pkg, binFirstLine: "#!/usr/bin/env node\r" })[0]).toMatch(/must start with exactly/);
    expect(checkNpmPackage((() => { const { binFirstLine: _, ...rest } = pkg; return rest; })())[0]).toMatch(/must start with exactly/);
    expect(checkNpmPackage({ ...pkg, binFirstLine: "'use strict';" })[0]).toMatch(/must start with exactly/);
  });
});
