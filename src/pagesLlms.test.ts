import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

// GitHub Pages serves the docs/ folder, so docs/llms.txt is the copy agents fetch
// from https://shatteredsovereign.github.io/sovereign-mcp-auditor/llms.txt.
// It must stay byte-identical to the root llms.txt, and the site footer must link it.
const root = path.resolve(__dirname, "..");
const read = (rel: string): string => readFileSync(path.join(root, rel), "utf8");

describe("GitHub Pages llms.txt", () => {
  it("serves a copy identical to the root llms.txt", () => {
    const rootText = read("llms.txt");
    expect(rootText.length).toBeGreaterThan(0);
    expect(read("docs/llms.txt")).toBe(rootText);
  });

  it("links llms.txt from the Pages index footer", () => {
    const html = read("docs/index.html");
    const footer = html.slice(html.indexOf("<footer>"), html.indexOf("</footer>"));
    expect(footer).toContain('href="llms.txt"');
  });
});
