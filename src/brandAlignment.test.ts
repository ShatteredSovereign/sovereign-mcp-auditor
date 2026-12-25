import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";

// Public Sovereign brand (sovereign-accounting PR #31, src/ui/design-system): exact Crown
// geometry and restrained obsidian / deep-purple / muted-gold / emerald tokens.
const root = path.join(__dirname, "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf-8");

const CROWN_PARTS: readonly string[] = [
  'viewBox="0 0 32 32"',
  '<rect x="2" y="2" width="28" height="28" rx="6" fill="#13131A" stroke="#3B2667" stroke-width="1.5"/>',
  '<path d="M7.5 21.5L9.5 11.5L13.5 15.5L16 9.5L18.5 15.5L22.5 11.5L24.5 21.5H7.5Z" fill="#C9A24B"/>',
  '<rect x="7.5" y="22.8" width="17" height="1.8" rx="0.9" fill="#D4AF37"/>',
];

const DARK_TOKENS: readonly string[] = ["#0C0C10", "#13131A", "#241B35", "#3B2667", "#C9A24B", "#D4AF37", "#2E9E6B"];
const LIGHT_TOKENS: readonly string[] = ["#FAF9F7", "#FFFFFF", "#342056", "#A67C1E", "#1F7A52"];
const LEGACY_COLORS = /#0e639c|#4caf50|#f44336|#ff9800|#4ec9b0|#b180d7|radial-gradient|linear-gradient/i;

describe("Sovereign brand alignment", () => {
  it.each(["media/panel/panel.html", "docs/index.html"])("renders the exact Sovereign Crown emblem in %s", (file) => {
    const html = read(file);
    for (const part of CROWN_PARTS) expect(html).toContain(part);
  });

  it("styles the webview panel with Sovereign tokens for dark and light VS Code themes", () => {
    const css = read("media/panel/panel.css");
    for (const token of [...DARK_TOKENS, ...LIGHT_TOKENS]) expect(css).toContain(token);
    expect(css).toContain("body.vscode-light");
    expect(css).toContain("font-variant-numeric: tabular-nums");
    expect(css).not.toMatch(LEGACY_COLORS);
    expect(css).not.toMatch(/box-shadow:\s*0 0/);
    expect(css).not.toMatch(/@import|url\(/i);
  });

  it("styles the Pages landing page with Sovereign tokens for light and dark schemes", () => {
    const html = read("docs/index.html");
    const landingTokens = [...DARK_TOKENS, ...LIGHT_TOKENS].filter((t) => t !== "#2E9E6B" && t !== "#1F7A52");
    for (const token of landingTokens) expect(html).toContain(token);
    expect(html).toContain("@media (prefers-color-scheme: dark)");
    expect(html).not.toMatch(LEGACY_COLORS);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/(?:src|href)\s*=\s*["']?(?:https?:)?\/\/[^"']*\.(?:css|woff2?|js)/i);
  });

  it("uses a currentColor Sovereign Crown + audit motif for the activity bar icon", () => {
    const svg = read("media/mcp-icon.svg");
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain("<circle");
    expect(svg).not.toMatch(/<script|onload=/i);
  });

  it("keeps the panel free of inline styles and event handlers", () => {
    const html = read("media/panel/panel.html");
    expect(html).not.toMatch(/\sstyle=|\son[a-z]+=/i);
    expect(html).toContain("default-src 'none'; style-src {{cspSource}}; script-src 'nonce-{{nonce}}';");
  });
});
