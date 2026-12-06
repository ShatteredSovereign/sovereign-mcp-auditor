import { describe, expect, it } from "vitest";
import { checkPackageFiles, REQUIRED_FILES } from "./packagingRules";

const GOOD = [...REQUIRED_FILES, "media/mcp-icon.svg", "out/auditorPanel.js", "out/configWriter.js"];

describe("checkPackageFiles", () => {
  it("accepts a complete, clean package", () => {
    expect(checkPackageFiles(GOOD)).toEqual([]);
  });

  it("accepts the `extension/` prefix that unzipped .vsix paths carry", () => {
    expect(checkPackageFiles(GOOD.map((f) => `extension/${f}`))).toEqual([]);
  });

  it("fails when the proxy script is missing - the 0.1.0 defect", () => {
    const problems = checkPackageFiles(GOOD.filter((f) => f !== "src/mcpProxy.js"));
    expect(problems).toEqual(["missing required file: src/mcpProxy.js"]);
  });

  it.each([
    ["PRODUCTION-DEPLOY.md", "deployment notes"],
    ["scripts/deploy.sh", "deployment or tooling directory"],
    [".env", "environment file"],
    [".env.local", "environment file"],
    ["keys/signing.pem", "key material"],
    ["id_rsa", "SSH key"],
    ["api-credentials.json", "secret-looking file name"],
    ["out/extension.js.map", "source map"],
    ["src/extension.ts", "TypeScript source"],
    ["src/backupStore.test.ts", "test file"],
    ["out/testSupport.js", "test helper"],
    ["node_modules/vitest/index.js", "dependencies must not be bundled"],
    ["old.vsix", "nested package"],
  ])("rejects %s", (file, reason) => {
    expect(checkPackageFiles([...GOOD, file])).toContain(`forbidden file: ${file} (${reason})`);
  });
});
