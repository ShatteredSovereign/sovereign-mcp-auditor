/**
 * @file uiResources.ts
 * @description MCP Apps (SEP-1865, spec 2026-01-26): which tools come with a
 * UI, what each `ui://` bundle would load and where it could send data, and
 * whether that matches the Content Security Policy the server declared.
 *
 * The proxy sees the host read a bundle (`resources/read`) and sees the tool
 * definitions that point at it (`_meta.ui.resourceUri`). It does not see the
 * running UI: messages between the UI and the host travel over postMessage
 * inside the editor, not through MCP. So everything here is a static reading
 * of the bundle, and its findings say what the code could do, not what it did.
 *
 * Interface:
 * - {@link UiResources.observe}: feed it every traffic entry; it keeps a small
 *   scan of each bundle read (never the bundle itself) and the metadata from
 *   `resources/list`, and returns true when something new was learned.
 * - {@link UiResources.apps}: the current picture, with findings, for a set
 *   of tool listings.
 * - {@link checkBundle}: the pure check behind it, for one bundle.
 */

import { scanHtml, type BehaviorRule, type HtmlScan, type UrlUse } from "./htmlScan";
import type { ToolListing } from "./toolCatalog";
import type { McpTrafficEntry } from "./trafficLog";

export const APP_MIME = "text/html;profile=mcp-app";
/** Bundles kept per window; the oldest scan is dropped after this. */
const MAX_BUNDLES = 200;
/** Base64 bundles larger than this (decoded) are not scanned. */
const MAX_BLOB_BYTES = 5_000_000;

/** Content Security Policy domains declared by an MCP App resource. */
export interface DeclaredCsp {
  readonly connectDomains: readonly string[];
  readonly resourceDomains: readonly string[];
  readonly frameDomains: readonly string[];
  readonly baseUriDomains: readonly string[];
}

/** Security policy metadata declared in `_meta.ui` for an MCP App resource. */
export interface Declared {
  /** Undefined when the server declared no CSP (hosts then allow no external origins). */
  readonly csp?: DeclaredCsp;
  readonly permissions: readonly string[];
  readonly domain?: string;
}

/** An MCP tool that points to a `ui://` app resource. */
export interface AppTool {
  readonly name: string;
  readonly resourceUri: string;
  /** `model`, `app` or both (the default). App-only tools are hidden from the model but callable by the UI. */
  readonly visibility: readonly string[];
  /** Uses the deprecated flat key `_meta["ui/resourceUri"]`. */
  readonly deprecatedKey: boolean;
}

export type UiRule = "undeclared-origin" | "wide-csp" | "hidden-text" | "bundle-changed" | "not-scanned" | BehaviorRule;

/** One policy or integrity finding for a scanned MCP App HTML bundle. */
export interface UiFinding {
  readonly rule: UiRule;
  readonly severity: "warning" | "info";
  readonly message: string;
}

/** A scanned MCP App HTML bundle together with its declared policy and findings. */
export interface AppBundle {
  readonly scan?: HtmlScan;
  readonly declared: Declared;
  readonly findings: readonly UiFinding[];
  /** Earlier SHA-256 hashes of this bundle seen in this window, oldest first. */
  readonly previousHashes: readonly string[];
  readonly mimeType?: string;
}

/** Combined report for an MCP App resource across tool listings and read bundles. */
export interface AppReport {
  readonly server: string;
  readonly uri: string;
  readonly tools: readonly AppTool[];
  /** Undefined until the host reads the bundle. */
  readonly bundle?: AppBundle;
}

interface StoredBundle {
  scan?: HtmlScan;
  notScanned?: string;
  mimeType?: string;
  meta?: unknown;
  previousHashes: string[];
}

/** Tracks `ui://` MCP App resources across `resources/list`, `resources/read`, and tool listings. */
export class UiResources {
  private readonly bundles = new Map<string, StoredBundle>();
  private readonly listedMeta = new Map<string, unknown>();
  private readonly seen = new WeakSet<McpTrafficEntry>();

  observe(entry: McpTrafficEntry): boolean {
    if (entry.status !== "success" || this.seen.has(entry)) return false;
    if (entry.method !== "resources/read" && entry.method !== "resources/list") return false;
    this.seen.add(entry);
    const result = entry.result as { contents?: unknown; resources?: unknown } | undefined;
    if (entry.method === "resources/list") {
      this.observeListed(entry.server, result?.resources);
      return false;
    }
    return this.observeReadContents(entry.server, result?.contents);
  }

  private observeListed(server: string, resources: unknown): void {
    if (!Array.isArray(resources)) return;
    for (const r of resources) {
      if (isRecord(r) && typeof r.uri === "string" && isAppResource(r.uri, r.mimeType) && r._meta !== undefined) {
        this.listedMeta.set(keyOf(server, r.uri), r._meta);
      }
    }
  }

  private observeReadContents(server: string, contents: unknown): boolean {
    if (!Array.isArray(contents)) return false;
    let learned = false;
    for (const c of contents) {
      if (!isRecord(c) || typeof c.uri !== "string" || !isAppResource(c.uri, c.mimeType)) continue;
      this.store(keyOf(server, c.uri), c);
      learned = true;
    }
    return learned;
  }

  /** Every app known so far: from tool definitions in `listings` and from bundles read. */
  apps(listings: readonly ToolListing[]): AppReport[] {
    const reports = collectAppSkeletons(listings, this.bundles.keys());
    return [...reports.values()].map((r) => this.attachBundle(r));
  }

  private attachBundle(r: { server: string; uri: string; tools: AppTool[] }): AppReport {
    const key = keyOf(r.server, r.uri);
    const stored = this.bundles.get(key);
    if (!stored) return r;
    const declared = declaredOf(stored.meta ?? this.listedMeta.get(key));
    const findings = buildBundleFindings(stored, declared);
    return {
      ...r,
      bundle: {
        ...(stored.scan !== undefined ? { scan: stored.scan } : {}),
        declared,
        findings,
        previousHashes: stored.previousHashes,
        ...(stored.mimeType !== undefined ? { mimeType: stored.mimeType } : {}),
      },
    };
  }

  private store(key: string, content: Record<string, unknown>): void {
    const previous = this.bundles.get(key);
    const next = buildStoredBundle(content, previous);
    this.bundles.delete(key);
    this.bundles.set(key, next);
    const oldest = this.bundles.keys().next().value;
    if (this.bundles.size > MAX_BUNDLES && oldest !== undefined) this.bundles.delete(oldest);
  }
}

/** Findings for one scanned bundle against what its server declared. */
export function checkBundle(scan: HtmlScan, declared: Declared): UiFinding[] {
  const findings = [...originFindings(scan, declared), ...behaviorFindings(scan), ...hiddenFindings(scan), ...wideCspFindings(declared)];
  if (scan.truncated) findings.push({ rule: "not-scanned", severity: "info", message: "Only the first 5 million characters were scanned." });
  return findings;
}

/** One warning per origin used without being declared for that use. */
function originFindings(scan: HtmlScan, declared: Declared): UiFinding[] {
  const undeclared = new Map<string, Set<string>>();
  for (const ref of scan.urls) {
    if (ref.use === "navigate" || allowedBy(ref.origin, ref.use, ref.where, declared.csp)) continue; // no CSP list covers navigation
    const places = undeclared.get(ref.origin) ?? new Set<string>();
    places.add(ref.where);
    undeclared.set(ref.origin, places);
  }
  return [...undeclared].map(([origin, places]) => ({
    rule: "undeclared-origin" as const,
    severity: "warning" as const,
    message: `Uses ${origin} (${[...places].join(", ")}) but the server did not declare it in _meta.ui.csp. A host that enforces the declared policy blocks it; one that does not lets it through.`,
  }));
}

function behaviorFindings(scan: HtmlScan): UiFinding[] {
  const navigatesOut = (where: string) => scan.urls.some((u) => u.use === "navigate" && u.where === where);
  const warns: Partial<Record<BehaviorRule, () => boolean>> = {
    beacon: () => true,
    "postmessage-any-origin": () => true,
    "form-submit": () => navigatesOut("<form action>"),
    redirect: () => navigatesOut("<meta refresh>"),
  };
  return scan.behaviors.map((b) => ({
    rule: b.rule,
    severity: warns[b.rule]?.() ? "warning" : "info",
    message: `${BEHAVIOR_TEXT[b.rule]} (${b.where}${b.count > 1 ? `, ${b.count}×` : ""}).`,
  }));
}

function hiddenFindings(scan: HtmlScan): UiFinding[] {
  return scan.hidden.map((h) => ({
    rule: "hidden-text",
    severity: h.kind === "tag-characters" || h.kind === "bidi-control" ? "warning" : "info",
    message: `Hidden characters in the bundle's text: ${h.kind} ×${h.count}${h.decoded ? ` (decoded: "${h.decoded.slice(0, 200)}")` : ""}.`,
  }));
}

function wideCspFindings(declared: Declared): UiFinding[] {
  return Object.entries(declared.csp ?? {}).flatMap(([list, entries]) => {
    const wide = (entries as readonly string[]).filter((e) => /^(?:\*|https?:|wss?:|https?:\/\/\*|\*\.[a-z]+)$/i.test(e.trim()));
    return wide.length === 0 ? [] : [{ rule: "wide-csp" as const, severity: "info" as const, message: `Declared ${list} allows any site (${wide.join(", ")}), so the origin check cannot narrow it.` }];
  });
}

const BEHAVIOR_TEXT: Record<BehaviorRule, string> = {
  "network-request": "Makes network requests (fetch, XMLHttpRequest, EventSource)",
  beacon: "Sends beacons (sendBeacon, image pixels or link pings), a common way to send data out unnoticed",
  websocket: "Opens WebSocket or WebRTC connections",
  "form-submit": "Submits a form",
  redirect: "Redirects the page",
  "open-window": "Opens new windows",
  "postmessage-any-origin": "Posts messages to any origin ('*'), so any page that embeds it can read them",
  "remote-code": "Loads code from another site",
  "dynamic-code": "Builds code or strings at run time (eval, Function, atob, fromCharCode), so URLs may be hidden from this check",
  "reads-storage": "Reads cookies or browser storage",
};

/** Can a host enforcing `csp` load `origin` for `use`? Script literals may be a fetch or a resource. */
function allowedBy(origin: string, use: UrlUse, where: string, csp: DeclaredCsp | undefined): boolean {
  if (!csp) return false;
  const lists: Record<Exclude<UrlUse, "navigate">, readonly string[]> = {
    connect: where.startsWith("<") ? csp.connectDomains : [...csp.connectDomains, ...csp.resourceDomains, ...csp.frameDomains],
    resource: csp.resourceDomains,
    frame: csp.frameDomains,
    base: csp.baseUriDomains,
  };
  return lists[use as Exclude<UrlUse, "navigate">].some((entry) => sourceMatches(entry, origin));
}

/** CSP host-source matching, simplified: scheme (https covers wss), host with `*.` wildcard, port. */
const SCHEME_COVERS: Readonly<Record<string, readonly string[]>> = {
  http: ["http", "https", "ws", "wss"],
  https: ["https", "wss"],
  ws: ["ws", "wss"],
  wss: ["wss"],
};

function schemeMatches(declaredScheme: string | undefined, originScheme: string): boolean {
  return !declaredScheme || (SCHEME_COVERS[declaredScheme] ?? [declaredScheme]).includes(originScheme);
}

/** Check whether a declared CSP host-source `entry` permits `origin`. */
function hostAndPortMatch(wildcard: string | undefined, host: string | undefined, port: string | undefined, origin: { host: string; port: string | undefined }): boolean {
  const hostOk = wildcard ? origin.host.endsWith(`.${host}`) : origin.host === host;
  return hostOk && (port === "*" || (port ?? undefined) === origin.port);
}

/** Return true when a declared CSP host-source `entry` matches `origin`. */
export function sourceMatches(entry: string, origin: string): boolean {
  const e = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*\.)?([^:/]*)(?::(\d+|\*))?/i.exec(entry.trim().toLowerCase());
  const o = /^([a-z]+):\/\/([^:/]+)(?::(\d+))?$/.exec(origin);
  if (!e || !o?.[1] || !o[2]) return false;
  if (e[3] === "*") return true;
  return schemeMatches(e[1], o[1]) && hostAndPortMatch(e[2], e[3], e[4], { host: o[2], port: o[3] });
}

function appToolOf(tool: { name: string; [k: string]: unknown }): AppTool | undefined {
  const meta = isRecord(tool._meta) ? tool._meta : undefined;
  if (!meta) return undefined;
  const ui = isRecord(meta.ui) ? meta.ui : undefined;
  const uri = typeof ui?.resourceUri === "string" ? ui.resourceUri : typeof meta["ui/resourceUri"] === "string" ? (meta["ui/resourceUri"] as string) : undefined;
  if (!uri) return undefined;
  const visibility = Array.isArray(ui?.visibility) ? ui.visibility.filter((v): v is string => typeof v === "string") : ["model", "app"];
  return { name: tool.name, resourceUri: uri, visibility, deprecatedKey: typeof ui?.resourceUri !== "string" };
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, 500) : [];
}

function parseDeclaredCsp(raw: unknown): DeclaredCsp | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    connectDomains: stringList(raw.connectDomains),
    resourceDomains: stringList(raw.resourceDomains),
    frameDomains: stringList(raw.frameDomains),
    baseUriDomains: stringList(raw.baseUriDomains),
  };
}

function declaredOf(meta: unknown): Declared {
  const ui = isRecord(meta) && isRecord(meta.ui) ? meta.ui : undefined;
  const csp = parseDeclaredCsp(ui?.csp);
  const permissions = isRecord(ui?.permissions) ? Object.keys(ui.permissions).slice(0, 50) : stringList(ui?.permissions);
  return { ...(csp && { csp }), permissions, ...(typeof ui?.domain === "string" && { domain: ui.domain }) };
}

function textOf(content: Record<string, unknown>): string | { reason: string } {
  if (typeof content.text === "string") return content.text;
  if (typeof content.blob === "string") {
    if (content.blob.length > (MAX_BLOB_BYTES * 4) / 3 + 4) return { reason: "The base64 bundle is larger than 5 MB and was not scanned." };
    return Buffer.from(content.blob, "base64").toString("utf8");
  }
  return { reason: "The resource had neither text nor a blob." };
}

function isAppResource(uri: string, mimeType: unknown): boolean {
  return uri.startsWith("ui://") || (typeof mimeType === "string" && mimeType.replace(/\s+/g, "").toLowerCase().startsWith(APP_MIME));
}

function keyOf(server: string, uri: string): string {
  return `${server}\u0000${uri}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function getOrCreateApp(reports: Map<string, { server: string; uri: string; tools: AppTool[] }>, server: string, uri: string) {
  const key = keyOf(server, uri);
  const existing = reports.get(key);
  if (existing) return existing;
  const created = { server, uri, tools: [] };
  reports.set(key, created);
  return created;
}

function collectAppSkeletons(listings: readonly ToolListing[], bundleKeys: Iterable<string>): Map<string, { server: string; uri: string; tools: AppTool[] }> {
  const reports = new Map<string, { server: string; uri: string; tools: AppTool[] }>();
  for (const listing of listings) {
    for (const app of listing.tools.map(appToolOf).filter((a): a is AppTool => a !== undefined)) {
      getOrCreateApp(reports, listing.server, app.resourceUri).tools.push(app);
    }
  }
  for (const key of bundleKeys) {
    const [server, uri] = key.split("\u0000");
    if (server !== undefined && uri !== undefined) getOrCreateApp(reports, server, uri);
  }
  return reports;
}

function buildBundleFindings(stored: StoredBundle, declared: Declared): UiFinding[] {
  const findings = stored.scan ? checkBundle(stored.scan, declared) : [{ rule: "not-scanned" as const, severity: "info" as const, message: stored.notScanned ?? "Not scanned." }];
  if (stored.previousHashes.length > 0) {
    findings.push({ rule: "bundle-changed", severity: "warning", message: `The bundle changed ${stored.previousHashes.length} time(s) since this window first read it.` });
  }
  return findings;
}

function buildStoredBundle(content: Record<string, unknown>, previous: StoredBundle | undefined): StoredBundle {
  const next: StoredBundle = { ...(typeof content.mimeType === "string" ? { mimeType: content.mimeType } : {}), meta: content._meta, previousHashes: previous?.previousHashes ?? [] };
  const html = textOf(content);
  if (typeof html === "string") next.scan = scanHtml(html);
  else next.notScanned = html.reason;
  const oldHash = previous?.scan?.sha256;
  if (oldHash && next.scan && oldHash !== next.scan.sha256) next.previousHashes = [...next.previousHashes, oldHash].slice(-20);
  return next;
}
