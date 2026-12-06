import * as path from "path";
import { describe, expect, it } from "vitest";
import { locateProxyScript } from "./proxyLocator";

describe("locateProxyScript", () => {
  const root = path.join(path.sep, "ext");
  const expected = path.join(root, "src", "mcpProxy.js");

  it("returns the script path when the file exists", () => {
    expect(locateProxyScript(root, (p) => p === expected)).toEqual({ found: true, path: expected });
  });

  it("explains the problem and says no config was changed when the file is missing", () => {
    const result = locateProxyScript(root, () => false);
    expect(result.found).toBe(false);
    if (!result.found) {
      expect(result.expectedPath).toBe(expected);
      expect(result.reason).toContain(expected);
      expect(result.reason).toContain("not changed");
    }
  });

  it("finds the real proxy in this repository", () => {
    expect(locateProxyScript(path.resolve(__dirname, "..")).found).toBe(true);
  });
});
