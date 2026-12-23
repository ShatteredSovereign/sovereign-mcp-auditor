import { describe, expect, it } from "vitest";
import {
  isOpenVsxEditor,
  MARKETPLACE_REVIEW_URL,
  OPEN_VSX_APP_NAMES,
  OPEN_VSX_REVIEW_URL,
  OPEN_VSX_URI_SCHEMES,
  reviewUrlFor,
} from "./marketplaceReview";

describe("reviewUrlFor: VS Code Marketplace", () => {
  it("uses the exact Marketplace review URL", () => {
    expect(MARKETPLACE_REVIEW_URL).toBe(
      "https://marketplace.visualstudio.com/items?itemName=TylerTolbert.sovereign-mcp-auditor&ssr=false#review-details",
    );
  });

  it.each([
    ["VS Code", { uriScheme: "vscode", appName: "Visual Studio Code" }],
    ["VS Code Insiders", { uriScheme: "vscode-insiders", appName: "Visual Studio Code - Insiders" }],
    ["VS Code exploration", { uriScheme: "vscode-exploration", appName: "Visual Studio Code - Exploration" }],
    ["an unknown editor", { uriScheme: "someeditor", appName: "Some Editor" }],
    ["nothing reported", {}],
    ["empty strings", { uriScheme: "", appName: "" }],
  ])("%s gets the Marketplace", (_label, editor) => {
    expect(reviewUrlFor(editor)).toBe(MARKETPLACE_REVIEW_URL);
  });

  it.each([
    ["a number", 42],
    ["null", null],
    ["an object", { toString: () => "cursor" }],
    ["an array", ["cursor"]],
    ["a boolean", true],
  ])("treats a non-string identity (%s) as unknown", (_label, value) => {
    expect(reviewUrlFor({ uriScheme: value, appName: value })).toBe(MARKETPLACE_REVIEW_URL);
  });

  it.each([
    ["a product name inside another word", "Cursoredit"],
    ["a product name as a prefix of a word", "Kiroshi Labs Editor"],
    ["a product name as a suffix of a word", "Mytrae"],
    ["a scheme that merely contains a name", undefined],
  ])("does not match %s", (_label, appName) => {
    expect(reviewUrlFor({ appName })).toBe(MARKETPLACE_REVIEW_URL);
  });

  it("does not match a scheme that merely contains a known scheme", () => {
    for (const scheme of ["notcursor", "cursor-nightly", "vscodium2", "xkiro"]) {
      expect(reviewUrlFor({ uriScheme: scheme })).toBe(MARKETPLACE_REVIEW_URL);
    }
  });
});

describe("reviewUrlFor: Open VSX", () => {
  it("uses the exact Open VSX reviews URL", () => {
    expect(OPEN_VSX_REVIEW_URL).toBe("https://open-vsx.org/extension/TylerTolbert/sovereign-mcp-auditor/reviews");
  });

  it("covers the documented editors by scheme and by name", () => {
    expect([...OPEN_VSX_URI_SCHEMES].sort()).toEqual(
      ["codium", "cursor", "kiro", "positron", "theia", "trae", "vscodium", "windsurf"],
    );
    expect([...OPEN_VSX_APP_NAMES].sort()).toEqual([...OPEN_VSX_URI_SCHEMES].sort());
  });

  it.each([...OPEN_VSX_URI_SCHEMES])("scheme %s gets Open VSX", (scheme) => {
    expect(reviewUrlFor({ uriScheme: scheme })).toBe(OPEN_VSX_REVIEW_URL);
  });

  it.each([
    ["VSCodium", "VSCodium"],
    ["Cursor", "Cursor"],
    ["Windsurf", "Windsurf"],
    ["Positron", "Positron"],
    ["Eclipse Theia", "Eclipse Theia"],
    ["Trae", "Trae"],
    ["Trae CN", "Trae CN"],
    ["Kiro", "Kiro"],
    ["a name with surrounding spaces", "  cursor  "],
    ["upper case", "CURSOR"],
    ["mixed case", "VsCoDiUm"],
  ])("app name %s gets Open VSX", (_label, appName) => {
    expect(reviewUrlFor({ appName })).toBe(OPEN_VSX_REVIEW_URL);
  });

  it.each([" Cursor ", "CURSOR", "WindSurf"])("scheme %s is compared case- and space-insensitively", (scheme) => {
    expect(reviewUrlFor({ uriScheme: scheme })).toBe(OPEN_VSX_REVIEW_URL);
  });

  it("uses the app name when the scheme is generic", () => {
    expect(reviewUrlFor({ uriScheme: "vscode", appName: "Cursor" })).toBe(OPEN_VSX_REVIEW_URL);
  });

  it("uses the scheme when the app name is generic", () => {
    expect(reviewUrlFor({ uriScheme: "windsurf", appName: "Visual Studio Code" })).toBe(OPEN_VSX_REVIEW_URL);
  });
});

describe("reviewUrlFor: look-alikes and hostile input", () => {
  it("sees through fullwidth characters (NFKC)", () => {
    expect(reviewUrlFor({ appName: "Ｃｕｒｓｏｒ" })).toBe(OPEN_VSX_REVIEW_URL);
    expect(reviewUrlFor({ uriScheme: "ｖｓｃｏｄｉｕｍ" })).toBe(OPEN_VSX_REVIEW_URL);
  });

  it("ignores zero-width and direction characters inside a name", () => {
    expect(reviewUrlFor({ appName: "Cur\u200bsor" })).toBe(OPEN_VSX_REVIEW_URL);
    expect(reviewUrlFor({ uriScheme: "ki\u200dro" })).toBe(OPEN_VSX_REVIEW_URL);
    expect(reviewUrlFor({ appName: "\ufeffWindsurf\u2066" })).toBe(OPEN_VSX_REVIEW_URL);
  });

  it("does not treat Cyrillic look-alikes as the product name", () => {
    // U+0441 CYRILLIC SMALL LETTER ES looks like "c" but is a different letter.
    expect(reviewUrlFor({ appName: "\u0441ursor" })).toBe(MARKETPLACE_REVIEW_URL);
  });

  it("always returns one of the two fixed URLs, never anything from the input", () => {
    const inputs: unknown[] = [
      "https://evil.example/cursor",
      "javascript:alert(1)",
      "cursor\nhttps://evil.example",
      "<script>cursor</script>",
      "cursor?x=1",
    ];
    for (const value of inputs) {
      expect([MARKETPLACE_REVIEW_URL, OPEN_VSX_REVIEW_URL]).toContain(reviewUrlFor({ uriScheme: value, appName: value }));
    }
  });

  it("stress: a 20 MB name is handled in bounded time", () => {
    const huge = "x".repeat(10_000_000) + " cursor " + "y".repeat(10_000_000);
    const started = performance.now();
    // Only the first 256 characters are examined, so a name buried later is not seen.
    expect(reviewUrlFor({ appName: huge })).toBe(MARKETPLACE_REVIEW_URL);
    expect(reviewUrlFor({ appName: "cursor " + huge })).toBe(OPEN_VSX_REVIEW_URL);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("stress: 200,000 lookups stay fast", () => {
    const started = performance.now();
    let openVsx = 0;
    for (let i = 0; i < 200_000; i++) {
      if (isOpenVsxEditor(i % 2 === 0 ? { uriScheme: "cursor" } : { appName: "Visual Studio Code" })) openVsx += 1;
    }
    expect(openVsx).toBe(100_000);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
