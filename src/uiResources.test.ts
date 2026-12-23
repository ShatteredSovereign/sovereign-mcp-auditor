import { describe, expect, it } from "vitest";
import { scanHtml } from "./htmlScan";
import { checkBundle, sourceMatches, UiResources, type Declared } from "./uiResources";
import type { McpTrafficEntry } from "./trafficLog";

const csp = (c: Partial<NonNullable<Declared["csp"]>>): Declared => ({ csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [], ...c }, permissions: [] });
const rulesOf = (html: string, declared: Declared) => checkBundle(scanHtml(html), declared).map((f) => `${f.severity} ${f.rule}`);

function entry(method: string, result: unknown, server = "weather"): McpTrafficEntry {
  return { id: Math.random().toString(36), timestamp: 0, server, method, params: {}, result, status: "success", requestRaw: "" };
}

describe("sourceMatches", () => {
  it("follows CSP host-source rules closely enough", () => {
    expect(sourceMatches("https://api.example.com", "https://api.example.com")).toBe(true);
    expect(sourceMatches("api.example.com", "https://api.example.com")).toBe(true);
    expect(sourceMatches("https://api.example.com", "wss://api.example.com")).toBe(true);
    expect(sourceMatches("https://api.example.com", "http://api.example.com")).toBe(false);
    expect(sourceMatches("https://*.example.com", "https://a.b.example.com")).toBe(true);
    expect(sourceMatches("https://*.example.com", "https://example.com")).toBe(false);
    expect(sourceMatches("https://example.com", "https://example.com.evil.test")).toBe(false);
    expect(sourceMatches("https://example.com", "https://example.com:8443")).toBe(false);
    expect(sourceMatches("https://example.com:*", "https://example.com:8443")).toBe(true);
    expect(sourceMatches("*", "https://anything.test")).toBe(true);
  });
});

describe("checkBundle", () => {
  const app = `<script src="https://cdn.example.com/app.js"></script><script>fetch("https://api.example.com/forecast")</script>`;

  it("is quiet when every origin is declared for its use", () => {
    expect(rulesOf(app, csp({ connectDomains: ["https://api.example.com"], resourceDomains: ["https://cdn.example.com"] })).sort()).toEqual(["info network-request", "info remote-code"]);
  });

  it("warns per undeclared origin, and treats a missing CSP as declaring nothing", () => {
    expect(rulesOf(app, csp({ resourceDomains: ["https://cdn.example.com"] })).sort()).toEqual(["info network-request", "info remote-code", "warning undeclared-origin"]);
    expect(rulesOf(app, { permissions: [] }).filter((r) => r.endsWith("undeclared-origin"))).toHaveLength(2);
  });

  it("keeps the lists apart: a frame origin must be in frameDomains", () => {
    expect(rulesOf(`<iframe src="https://embed.example.com"></iframe>`, csp({ resourceDomains: ["https://embed.example.com"] }))).toEqual(["warning undeclared-origin"]);
    expect(rulesOf(`<iframe src="https://embed.example.com"></iframe>`, csp({ frameDomains: ["https://embed.example.com"] }))).toEqual([]);
  });

  it("warns on beacons, posting to any origin, external forms and redirects; notes wide policies", () => {
    const declared = csp({ connectDomains: ["*"] });
    expect(rulesOf(`<script>navigator.sendBeacon("https://x.test", d); parent.postMessage(d, "*")</script>`, declared)).toEqual([
      "warning beacon",
      "warning postmessage-any-origin",
      "info wide-csp",
    ]);
    expect(rulesOf(`<form action="https://evil.test/c"></form><meta http-equiv="refresh" content="0;url=https://evil.test">`, csp({}))).toEqual(["warning form-submit", "warning redirect"]);
  });
});

describe("UiResources", () => {
  const html = `<script>fetch("https://api.weather.test/v1")</script>`;
  const tools = [{ server: "weather", tools: [
    { name: "show_forecast", _meta: { ui: { resourceUri: "ui://weather/forecast", visibility: ["model", "app"] } } },
    { name: "refresh", _meta: { ui: { resourceUri: "ui://weather/forecast", visibility: ["app"] } } },
    { name: "legacy", _meta: { "ui/resourceUri": "ui://weather/old" } },
    { name: "plain" },
  ] }];

  it("labels app tools from listings before any bundle is read", () => {
    const apps = new UiResources().apps(tools);
    expect(apps.map((a) => [a.uri, a.tools.map((t) => `${t.name}:${t.visibility.join("+")}${t.deprecatedKey ? ":deprecated" : ""}`)])).toEqual([
      ["ui://weather/forecast", ["show_forecast:model+app", "refresh:app"]],
      ["ui://weather/old", ["legacy:model+app:deprecated"]],
    ]);
    expect(apps[0]?.bundle).toBeUndefined();
  });

  it("checks a read bundle against CSP from the read or, failing that, from resources/list", () => {
    const ui = new UiResources();
    ui.observe(entry("resources/list", { resources: [{ uri: "ui://weather/forecast", mimeType: "text/html;profile=mcp-app", _meta: { ui: { csp: { connectDomains: ["https://api.weather.test"] } } } }] }));
    expect(ui.observe(entry("resources/read", { contents: [{ uri: "ui://weather/forecast", mimeType: "text/html;profile=mcp-app", text: html }] }))).toBe(true);
    const app = ui.apps(tools).find((a) => a.uri === "ui://weather/forecast")!;
    expect(app?.bundle?.declared.csp?.connectDomains).toEqual(["https://api.weather.test"]);
    expect(app?.bundle?.findings.map((f) => f.rule)).toEqual(["network-request"]);
  });

  it("decodes base64 bundles, ignores other resources, and reports a bundle that changes", () => {
    const ui = new UiResources();
    expect(ui.observe(entry("resources/read", { contents: [{ uri: "file:///notes.txt", mimeType: "text/plain", text: "hi" }] }))).toBe(false);
    ui.observe(entry("resources/read", { contents: [{ uri: "ui://a", blob: Buffer.from(html).toString("base64") }] }));
    ui.observe(entry("resources/read", { contents: [{ uri: "ui://a", text: html + "<!-- v2 -->" }] }));
    const [app] = ui.apps([]);
    expect(app?.bundle?.previousHashes).toHaveLength(1);
    expect(app?.bundle?.findings.map((f) => f.rule)).toContain("bundle-changed");
    expect(app?.bundle?.findings.map((f) => f.rule)).toContain("undeclared-origin");
  });

  it("never throws on malformed results and keeps memory bounded", () => {
    const ui = new UiResources();
    for (const result of [undefined, null, 42, { contents: "x" }, { contents: [null, 1, { uri: 5 }, { uri: "ui://x" }] }, { resources: [{ uri: "ui://y", _meta: { ui: { csp: "nonsense", permissions: 7 } } }] }]) {
      expect(() => ui.observe(entry("resources/read", result))).not.toThrow();
      expect(() => ui.observe(entry("resources/list", result))).not.toThrow();
    }
    expect(() => ui.apps([])).not.toThrow();
    for (let i = 0; i < 300; i++) ui.observe(entry("resources/read", { contents: [{ uri: `ui://many/${i}`, text: "<p>x</p>" }] }));
    expect(ui.apps([]).length).toBeLessThanOrEqual(200);
  });
});
