/**
 * @file panelHtml.ts
 * @description The Traffic Inspector page. Its markup, styles and script live
 * in `media/panel/` as ordinary files (linted, and readable without a template
 * string in the way); this module fills the template's placeholders.
 *
 * The page's Content-Security-Policy allows styles only from the extension and
 * scripts only with a fresh nonce, so nothing injected into the page from MCP
 * traffic can run or restyle it.
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";

/** The files of the page, relative to the extension root. */
export const PANEL_FILES = {
  html: "media/panel/panel.html",
  style: "media/panel/panel.css",
  script: "media/panel/panel.js",
} as const;

/** What the template needs from the webview that will show it. */
export interface PanelPageValues {
  /** `webview.cspSource`: the origin the webview serves extension files from. */
  readonly cspSource: string;
  /** Webview URI of {@link PANEL_FILES.style}. */
  readonly styleUri: string;
  /** Webview URI of {@link PANEL_FILES.script}. */
  readonly scriptUri: string;
  /** Latency (ms) at which a call is marked slow. Anything but a positive finite number falls back to the default. */
  readonly slowCallThresholdMs: unknown;
  /** Script nonce; a fresh random one when absent (tests pass a fixed one). */
  readonly nonce?: string;
}

/** Latency (ms) at which a call is marked slow, unless `slowCallThresholdMs` says otherwise. */
export const DEFAULT_SLOW_CALL_MS = 1000;

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

/**
 * Fill `template`'s `{{name}}` placeholders. Every value is attribute-escaped,
 * and a placeholder the template uses but `values` lacks throws, so a renamed
 * placeholder fails the tests instead of shipping a broken page.
 */
export function fillPanelTemplate(template: string, values: PanelPageValues): string {
  const filled: Record<string, string> = {
    cspSource: values.cspSource,
    styleUri: values.styleUri,
    scriptUri: values.scriptUri,
    slowCallThresholdMs: String(slowCallMs(values.slowCallThresholdMs)),
    nonce: values.nonce ?? crypto.randomBytes(16).toString("hex"),
  };
  return template.replace(PLACEHOLDER, (_match, name: string) => {
    const value = filled[name];
    if (value === undefined) throw new Error(`panel template uses an unknown placeholder {{${name}}}`);
    return escapeAttribute(value);
  });
}

/** Read the page template from an installed extension at `extensionPath`. */
export function readPanelTemplate(extensionPath: string): string {
  return fs.readFileSync(path.join(extensionPath, PANEL_FILES.html), "utf-8");
}

function slowCallMs(configured: unknown): number {
  return typeof configured === "number" && Number.isFinite(configured) && configured > 0 ? Math.round(configured) : DEFAULT_SLOW_CALL_MS;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
