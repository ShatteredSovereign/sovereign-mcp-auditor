import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SLOW_CALL_MS, fillPanelTemplate, PANEL_FILES, readPanelTemplate } from "./panelHtml";

const root = path.join(__dirname, "..");
const values = { cspSource: "vscode-resource:", styleUri: "res/panel.css", scriptUri: "res/panel.js", slowCallThresholdMs: 750, nonce: "n0nce" };
type Overrides = Partial<Omit<typeof values, "slowCallThresholdMs">> & { slowCallThresholdMs?: unknown };
const page = (over: Overrides = {}): string => fillPanelTemplate(readPanelTemplate(root), { ...values, ...over });

describe("panel page", () => {
  it("fills every placeholder in the shipped template", () => {
    const html = page();
    expect(html).not.toMatch(/\{\{|\}\}/);
    expect(html).toContain('href="res/panel.css"');
    expect(html).toContain('<script nonce="n0nce" src="res/panel.js"></script>');
    expect(html).toContain('data-slow-call-ms="750"');
  });

  it("allows only extension styles and the nonce script: no inline code or styles", () => {
    const html = page();
    const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(csp).toBe("default-src 'none'; style-src vscode-resource:; script-src 'nonce-n0nce';");
    expect(csp).not.toMatch(/unsafe-(?:inline|eval)/);
    expect(html).not.toMatch(/\sstyle=|\son[a-z]+=/i);
    expect(html.match(/<script\b[^>]*>/gi)).toEqual(['<script nonce="n0nce" src="res/panel.js">']);
  });

  it("keeps markup the script builds free of inline styles, which the policy would block", () => {
    const script = fs.readFileSync(path.join(root, PANEL_FILES.script), "utf-8");
    expect(script).not.toMatch(/style=|\bon[a-z]+=/i);
  });

  it("makes a fresh random nonce when none is given", () => {
    const nonce = (html: string) => /nonce="([^"]+)"/.exec(html)?.[1];
    const { nonce: _unused, ...withoutNonce } = values;
    const a = fillPanelTemplate(readPanelTemplate(root), withoutNonce);
    const b = fillPanelTemplate(readPanelTemplate(root), withoutNonce);
    expect(nonce(a)).toMatch(/^[0-9a-f]{32}$/);
    expect(nonce(a)).not.toBe(nonce(b));
  });

  it.each([[undefined], [0], [-5], [Number.NaN], [Number.POSITIVE_INFINITY], ["2000"]])("falls back to the default slow-call threshold for %s", (configured) => {
    expect(page({ slowCallThresholdMs: configured })).toContain(`data-slow-call-ms="${String(DEFAULT_SLOW_CALL_MS)}"`);
  });

  it("escapes values and refuses a placeholder it does not know", () => {
    expect(fillPanelTemplate('<a href="{{styleUri}}">', { ...values, styleUri: '"><script>x</script>' })).toBe('<a href="&quot;&gt;&lt;script&gt;x&lt;/script&gt;">');
    expect(() => fillPanelTemplate("{{bogus}}", values)).toThrow("unknown placeholder {{bogus}}");
  });

  it("ships every page file", () => {
    for (const file of Object.values(PANEL_FILES)) expect(fs.existsSync(path.join(root, file)), file).toBe(true);
  });
});
