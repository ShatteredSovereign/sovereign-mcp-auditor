/**
 * @file sarif.ts
 * @description Turns a {@link ScanReport} into a SARIF 2.1.0 log, the format
 * GitHub code scanning, the VS Code SARIF viewer and most CI dashboards read.
 * The CLI calls {@link formatSarif} for `--format sarif`; nothing else here is
 * public.
 *
 * Mapping:
 * - one rule per finding category; one result per finding;
 * - critical and high are `error`, medium is `warning`, info is `note`. GitHub
 *   ranks alerts by the `security-severity` property (numeric), which a result
 *   carries exactly and a rule carries as the worst level seen in this run;
 * - a location is the scanned source file, made relative to the root folder and
 *   percent-encoded. A file outside that root is never named by path: the result
 *   falls back to the config file that declares the server when that lies inside
 *   the root, and otherwise has only a logical location (the server), which GitHub
 *   code scanning cannot place on a file;
 * - the line is the finding's line; fingerprints leave the line out so an alert
 *   survives edits above it.
 *
 * Every string that came from a config or a scanned file passes through
 * `reveal` (hiddenText.ts) and `clean` below, so ANSI escapes, bidi controls and
 * invisible characters show as markers in whichever viewer renders the log, and
 * lone surrogates never reach the JSON. The report itself already holds no
 * secrets (scan.ts); this module adds none.
 */

import * as crypto from "crypto";
import * as path from "path";
import { reveal } from "./hiddenText";
import type { ScanReport, ScannedConfig, ScannedServer } from "./scan";
import type { StaticFinding } from "./staticAnalyzer";

type Severity = StaticFinding["severity"];
type PathApi = typeof path.posix;

const MAX_SARIF_MESSAGE_TARGET = 40;

/** Options controlling SARIF 2.1.0 report serialization. */
export interface SarifOptions {
  /** Folder file locations are relative to. */
  readonly root: string;
  /** This tool's version, for `tool.driver`. */
  readonly toolVersion: string;
  /** Path rules to apply to the report's file paths; the host's by default. Tests use it to cover both Windows and POSIX paths on any OS. */
  readonly pathApi?: PathApi;
}

export const SARIF_VERSION = "2.1.0";
export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
const REPO_URL = "https://github.com/ShatteredSovereign/sovereign-mcp-auditor";
const SRCROOT = "%SRCROOT%";
const FINGERPRINT_KEY = "sovereignMcpAuditor/v1";

/** Longest text taken from a config or a scanned file: a server name, a snippet, a path in a message. */
const MAX_TEXT = 300;

const LEVEL: Readonly<Record<Severity, "error" | "warning" | "note">> = { critical: "error", high: "error", medium: "warning", info: "note" };
/** GitHub's bands: above 9 critical, 7 to 8.9 high, 4 to 6.9 medium. Info findings carry none. */
const SECURITY_SEVERITY: Readonly<Partial<Record<Severity, string>>> = { critical: "9.5", high: "8.0", medium: "5.0" };
const RANK: Readonly<Record<Severity, number>> = { info: 0, medium: 1, high: 2, critical: 3 };

/**
 * What each finding category means, in one line. Keyed by the category names in
 * staticRules.ts; sarif.test.ts fails when a rule has no entry here.
 */
const RULE_TEXT: Readonly<Record<string, { readonly name: string; readonly summary: string }>> = {
  "shell-execution": { name: "ShellExecution", summary: "Runs other programs or shell commands" },
  "broad-file-access": { name: "BroadFileAccess", summary: "Reads or writes files across the file system" },
  "file-deletion": { name: "FileDeletion", summary: "Deletes files or folders" },
  "outbound-network": { name: "OutboundNetwork", summary: "Makes outbound network requests" },
  "url-literal": { name: "UrlLiteral", summary: "Contains a URL literal the server may contact" },
  "env-access": { name: "EnvironmentAccess", summary: "Reads environment variables, which may hold secrets" },
  "dynamic-code": { name: "DynamicCode", summary: "Evaluates code built at run time" },
  database: { name: "DatabaseAccess", summary: "Connects to a database" },
  "hardcoded-credential": { name: "HardcodedCredential", summary: "Contains what looks like a hardcoded credential" },
  "privilege-escalation": { name: "PrivilegeEscalation", summary: "Uses or asks for elevated privileges" },
  "dynamic-module": { name: "DynamicModuleLoad", summary: "Loads a module by a computed name" },
  "obfuscated-call": { name: "ObfuscatedCall", summary: "Builds method or global names at run time" },
  "process-call": { name: "ProcessCall", summary: "Calls exec or spawn" },
  "encoded-data": { name: "EncodedData", summary: "Decodes embedded data at run time" },
  obfuscation: { name: "Obfuscation", summary: "Combines techniques that hide which module or command runs" },
};

const HELP =
  "Pattern matching on source code points at lines worth reading; a clean result does not prove a server safe. " +
  "Check whether the server needs this capability and what input reaches it.";

interface SarifLocation {
  physicalLocation?: {
    artifactLocation: { uri: string; uriBaseId: string };
    region?: { startLine: number; snippet?: { text: string } };
  };
  logicalLocations?: { name: string; fullyQualifiedName: string }[];
}

interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: "error" | "warning" | "note";
  message: { text: string };
  locations: SarifLocation[];
  partialFingerprints: Record<string, string>;
  properties: Record<string, string>;
}

interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  help: { text: string };
  helpUri: string;
  defaultConfiguration: { level: "error" | "warning" | "note" };
  properties: { tags: string[]; precision: string; "security-severity"?: string };
}

/** Top-level SARIF 2.1.0 log object produced by {@link toSarif}. */
export interface SarifLog {
  $schema: string;
  version: string;
  runs: unknown[];
}

/** Lone surrogates are not valid text and make `encodeURIComponent` throw. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Interlinear annotation marks and the unassigned code points after the tag block: default-ignorable, so invisible, and not among the characters `reveal` marks. */
const EXTRA_HIDDEN = /[\uFFF9-\uFFFB\u{E0080}-\u{E00FF}]/gu;

/** Untrusted text made safe to show: hidden characters revealed, cut to {@link MAX_TEXT}, no lone surrogates. */
function clean(text: string, max = MAX_TEXT): string {
  // Line breaks would let a value pose as several lines of a message.
  const shown = reveal(text)
    .replace(/[\t\r\n\u2028\u2029]+/g, " ")
    .replace(EXTRA_HIDDEN, (ch) => `⟦U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}⟧`);
  const cut = shown.length > max ? `${shown.slice(0, max)}…` : shown;
  return cut.replace(LONE_SURROGATE, "\uFFFD");
}

/** SARIF message text treats `[text](n)` as a link to a related location and `\\` as an escape, so a hostile name cannot forge one. */
function escapeMessage(text: string): string {
  return text.replace(/[\\[\]]/g, (ch) => `\\${ch}`);
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment.replace(LONE_SURROGATE, "\uFFFD")).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * `file` as a URI relative to `root`, or undefined when it is not strictly inside
 * it. Resolves `..` first, so `root/../secret` and a path on another drive both
 * come back undefined rather than as a traversal.
 */
function relativeUri(file: string, root: string, p: PathApi): string | undefined {
  const rel = p.relative(root, p.resolve(root, file));
  if (rel === "" || rel === ".." || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel)) return undefined;
  return rel.split(p.sep).map(encodeSegment).join("/");
}

function fingerprint(parts: readonly string[]): string {
  return crypto.createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 32);
}

/** Ids of rules in the order first seen, with the worst severity each had. */
class RuleBook {
  private readonly index = new Map<string, { position: number; worst: Severity }>();
  private readonly categories: string[] = [];

  idFor(category: string): string {
    return `mcp-auditor/${category.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80)}`;
  }

  /** The rule's position in `tool.driver.rules`, recording the finding's severity. */
  note(category: string, severity: Severity): number {
    const id = this.idFor(category);
    const known = this.index.get(id);
    if (known) {
      if (RANK[severity] > RANK[known.worst]) known.worst = severity;
      return known.position;
    }
    this.index.set(id, { position: this.index.size, worst: severity });
    this.categories.push(category);
    return this.index.size - 1;
  }

  rules(): SarifRule[] {
    return this.categories.map((category) => {
      const id = this.idFor(category);
      const worst = this.index.get(id)?.worst ?? "info";
      // Own properties only: a category named "constructor" must not find Object's.
      const text = Object.prototype.hasOwnProperty.call(RULE_TEXT, category) ? RULE_TEXT[category] : { name: clean(category, 80), summary: `Finding category ${clean(category, 80)}` };
      const severity = SECURITY_SEVERITY[worst];
      return {
        id,
        name: text?.name ?? id,
        shortDescription: { text: text?.summary ?? id },
        help: { text: HELP },
        helpUri: `${REPO_URL}#command-line-scan`,
        defaultConfiguration: { level: LEVEL[worst] },
        properties: { tags: ["security", "mcp"], precision: "medium", ...(severity ? { "security-severity": severity } : {}) },
      };
    });
  }
}

interface Context {
  readonly root: string;
  readonly p: PathApi;
  readonly rules: RuleBook;
  /** How many results already have a fingerprint, so identical findings stay distinct. */
  readonly seen: Map<string, number>;
}

function locationFor(finding: StaticFinding, config: ScannedConfig, server: ScannedServer, ctx: Context): { location: SarifLocation; uri?: string } {
  const logicalLocations = [{ name: clean(server.name, 120), fullyQualifiedName: clean(`${config.harness}/${server.name}`, 160) }];
  const sourceUri = finding.file !== undefined ? relativeUri(finding.file, ctx.root, ctx.p) : undefined;
  const uri = sourceUri ?? relativeUri(config.filePath, ctx.root, ctx.p);
  if (uri === undefined) return { location: { logicalLocations } };
  // A line number only means something in the file it came from, not in the config file we fell back to.
  const inSource = sourceUri !== undefined;
  const rawLine = finding.line;
  const line = typeof rawLine === "number" && Number.isSafeInteger(rawLine) && rawLine >= 1 && rawLine <= 2 ** 31 - 1 ? rawLine : undefined;
  const snippet = inSource && finding.snippet ? clean(finding.snippet, 200) : undefined;
  const region = inSource && line !== undefined ? { startLine: line, ...(snippet ? { snippet: { text: snippet } } : {}) } : undefined;
  return {
    uri,
    location: { physicalLocation: { artifactLocation: { uri, uriBaseId: SRCROOT }, ...(region ? { region } : {}) }, logicalLocations },
  };
}

function resultFor(finding: StaticFinding, config: ScannedConfig, server: ScannedServer, ctx: Context): SarifResult {
  const { location, uri } = locationFor(finding, config, server, ctx);
  const ruleIndex = ctx.rules.note(finding.category, finding.severity);
  const ruleId = ctx.rules.idFor(finding.category);
  const description = clean(finding.description, 500);
  const text = `${description} (server ${clean(server.name, 120)}, ${clean(config.harness, 60)})`;
  const base = fingerprint([ruleId, uri ?? "", config.harness, server.name, (finding.snippet ?? finding.description).replace(/\s+/g, " ").trim()]);
  const occurrence = (ctx.seen.get(base) ?? 0) + 1;
  ctx.seen.set(base, occurrence);
  const score = SECURITY_SEVERITY[finding.severity];
  return {
    ruleId,
    ruleIndex,
    level: LEVEL[finding.severity],
    message: { text: escapeMessage(text) },
    locations: [location],
    partialFingerprints: { [FINGERPRINT_KEY]: `${base}:${occurrence}` },
    properties: { severity: finding.severity, ...(score ? { "security-severity": score } : {}) },
  };
}

function* eachFinding(report: ScanReport): Generator<{ finding: StaticFinding; config: ScannedConfig; server: ScannedServer }> {
  for (const config of report.configs) {
    for (const server of config.servers) {
      for (const finding of server.findings) yield { finding, config, server };
    }
  }
}

/** Config files the scan could not read, as run-level warnings (not results: no rule was broken). */
function notifications(report: ScanReport, ctx: Context): unknown[] {
  return report.problems.map((problem) => {
    const uri = relativeUri(problem.filePath, ctx.root, ctx.p);
    return {
      level: "warning",
      message: { text: escapeMessage(`Config file could not be read: ${clean(problem.filePath)}: ${clean(problem.reason)}`) },
      ...(uri ? { locations: [{ physicalLocation: { artifactLocation: { uri, uriBaseId: SRCROOT } } }] } : {}),
    };
  });
}

/** Convert a static {@link ScanReport} into a SARIF 2.1.0 log object. */
export function toSarif(report: ScanReport, options: SarifOptions): SarifLog {
  const ctx: Context = { root: options.root, p: options.pathApi ?? path, rules: new RuleBook(), seen: new Map() };
  const results: SarifResult[] = [];
  for (const { finding, config, server } of eachFinding(report)) results.push(resultFor(finding, config, server, ctx));
  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: "sovereign-mcp-auditor",
            version: clean(options.toolVersion, MAX_SARIF_MESSAGE_TARGET),
            informationUri: REPO_URL,
            rules: ctx.rules.rules(),
          },
        },
        originalUriBaseIds: { [SRCROOT]: { description: { text: "The folder the scan's file paths are relative to." } } },
        invocations: [{ executionSuccessful: true, toolExecutionNotifications: notifications(report, ctx), properties: { serversNotScanned: report.counts["not-scanned"] } }],
        results,
      },
    ],
  };
}

/** The report as SARIF 2.1.0 JSON text. */
export function formatSarif(report: ScanReport, options: SarifOptions): string {
  return JSON.stringify(toSarif(report, options), null, 2);
}
