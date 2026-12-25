/**
 * Sovereign MCP Auditor — Static Analyzer
 *
 * Pre-flight scan of MCP server source code for risky capabilities (running
 * programs, deleting files, network calls, dynamic code, hardcoded secrets).
 * Pattern matching on comment-free source, per language: it points at lines
 * worth reading, it does not prove a server safe or unsafe.
 */

import * as fs from "fs";
import * as path from "path";
import { readBoundedUtf8 } from "./boundedRead";
import { languageFor, stripSource, type SourceLanguage } from "./sourceStripper";
import { COMBINATION_LINE_SPAN, COMBINATION_RULES, DANGER_PATTERNS, type StaticSeverity } from "./staticRules";

/** One capability or risk finding from static analysis of MCP server source code. */
export interface StaticFinding {
  /** `info` findings are context (a URL in a string, say) and do not raise the risk level. */
  severity: StaticSeverity;
  category: string;
  description: string;
  file?: string;
  line?: number;
  snippet?: string;
}

/** Aggregate static-analysis report for one MCP server's source files. */
export interface StaticAnalysisResult {
  serverName: string;
  sourcePath: string;
  scanned: boolean;
  findings: StaticFinding[];
  summary: string;
  /** `not-scanned`: no source was read, so nothing is known; see `reason`. */
  riskLevel: "clean" | "medium" | "high" | "critical" | "not-scanned";
  /** Why the source was not scanned, or which files could not be read. */
  reason?: string;
  /** Files whose scan hit {@link FILE_SCAN_BUDGET_MS} and stopped early; their findings are partial. */
  incompleteFiles?: string[];
}

const SCANNABLE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".py", ".go", ".rs"]);

/** Files bigger than this are skipped (bundles and generated code); reported as not read. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Time one file may take. Every rule is linear, so a 2 MB file takes well under
 * a second; this is a backstop for a rule that turns out not to be. A file that
 * hits it is reported as partly scanned, never as clean without a word.
 */
export const FILE_SCAN_BUDGET_MS = 3000;

/** Findings kept per rule per file. The report shows five per server, and a file with 300,000 calls should not make 300,000 findings. */
const MAX_FINDINGS_PER_RULE = 25;

/** What scanning one file's text found. */
export interface TextScan {
  findings: StaticFinding[];
  /** False when the time budget ran out before every rule had run. */
  complete: boolean;
}

/** Scan one file. Returns null when it cannot be read. */
export function scanFile(filePath: string, budgetMs = FILE_SCAN_BUDGET_MS): TextScan | null {
  const language = languageFor(path.extname(filePath));
  if (!language) return { findings: [], complete: true };
  let content: string;
  try {
    content = readBoundedUtf8(filePath, MAX_FILE_BYTES);
  } catch {
    return null;
  }
  return scanSource(content, language, filePath, budgetMs);
}

/** Scan source text and return its findings. Exported for tests. */
export function scanText(content: string, language: SourceLanguage, filePath?: string): StaticFinding[] {
  return scanSource(content, language, filePath).findings;
}

/**
 * Run every rule for `language` over `content` with comments blanked out.
 * Stops between rules, or every few hundred matches, once `budgetMs` is spent.
 */
interface ScanRuleState {
  readonly deadline: number;
  readonly code: string;
  readonly codeWithoutStrings: string;
  readonly lines: readonly string[];
  readonly lineOf: (offset: number) => number;
  readonly findings: StaticFinding[];
  readonly seen: Set<string>;
  readonly filePath?: string;
}

function addStaticFinding(state: ScanRuleState, finding: Omit<StaticFinding, "file" | "snippet">): boolean {
  const key = `${finding.category}:${finding.line ?? 0}`;
  if (state.seen.has(key)) return false;
  state.seen.add(key);
  const snippet = finding.line ? state.lines[finding.line - 1]?.trim().slice(0, 120) : undefined;
  state.findings.push({
    ...finding,
    ...(state.filePath !== undefined ? { file: state.filePath } : {}),
    ...(snippet !== undefined ? { snippet } : {}),
  });
  return true;
}

function shouldSkipRule(state: ScanRuleState, check: (typeof DANGER_PATTERNS)[number], language: SourceLanguage): boolean {
  if (check.languages && !check.languages.includes(language)) return true;
  return Boolean(check.requires && !check.requires.test(state.code));
}

function compileGlobalPattern(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
}

function recordRuleMatch(state: ScanRuleState, check: (typeof DANGER_PATTERNS)[number], match: RegExpExecArray): boolean {
  if (check.validate && !check.validate(match)) return false;
  return addStaticFinding(state, {
    severity: check.severity,
    category: check.category,
    description: check.description,
    line: state.lineOf(match.index ?? 0),
  });
}

const DEADLINE_CHECK_STRIDE = 256;

function isPastRuleDeadline(matches: number, deadline: number): boolean {
  return matches % DEADLINE_CHECK_STRIDE === 0 && performance.now() > deadline;
}

function runSingleRule(state: ScanRuleState, check: (typeof DANGER_PATTERNS)[number], language: SourceLanguage): boolean {
  if (shouldSkipRule(state, check, language)) return true;
  const target = check.ignoreStrings ? state.codeWithoutStrings : state.code;
  let kept = 0;
  let matches = 0;
  for (const match of target.matchAll(compileGlobalPattern(check.pattern))) {
    if (isPastRuleDeadline(++matches, state.deadline)) return false;
    if (recordRuleMatch(state, check, match) && ++kept >= MAX_FINDINGS_PER_RULE) break;
  }
  return true;
}

/** Run all static-analysis rules for `language` over `content` within `budgetMs`. */
export function scanSource(content: string, language: SourceLanguage, filePath?: string, budgetMs = FILE_SCAN_BUDGET_MS): TextScan {
  const { code, codeWithoutStrings } = stripSource(content, language);
  const state: ScanRuleState = {
    deadline: performance.now() + budgetMs,
    code,
    codeWithoutStrings,
    lines: content.split("\n"),
    lineOf: lineFinder(code),
    findings: [],
    seen: new Set<string>(),
    ...(filePath !== undefined ? { filePath } : {}),
  };
  for (const check of DANGER_PATTERNS) {
    if (performance.now() > state.deadline || !runSingleRule(state, check, language)) {
      return { findings: combine(state.findings, filePath), complete: false };
    }
  }
  return { findings: combine(state.findings, filePath), complete: true };
}

/** Signal-only categories: inputs to combinations, never reported themselves. */
const SIGNAL_ONLY = new Set(DANGER_PATTERNS.filter((p) => p.signalOnly).map((p) => p.category));

/** Add the combination findings, then drop the signal-only ones. */
function combine(findings: StaticFinding[], filePath?: string): StaticFinding[] {
  return withCombinations(findings, filePath).filter((f) => !SIGNAL_ONLY.has(f.category));
}

/** Add one finding per {@link COMBINATION_RULES} entry whose two signals occur within {@link COMBINATION_LINE_SPAN} lines. */
function findCombinationLine(findings: readonly StaticFinding[], cats: readonly [string, string]): number | undefined {
  const a = findings.filter((f) => f.category === cats[0]).map((f) => f.line ?? 0);
  const b = findings.filter((f) => f.category === cats[1]).map((f) => f.line ?? 0);
  return a.find((x) => b.some((y) => Math.abs(x - y) <= COMBINATION_LINE_SPAN));
}

function withCombinations(findings: StaticFinding[], filePath?: string): StaticFinding[] {
  for (const rule of COMBINATION_RULES) {
    const line = findCombinationLine(findings, rule.all);
    if (line === undefined) continue;
    const snippet = findings.find((f) => f.category === rule.all[0] && f.line === line)?.snippet;
    findings.push({
      severity: rule.severity,
      category: rule.category,
      description: rule.description,
      ...(filePath !== undefined ? { file: filePath } : {}),
      line,
      ...(snippet !== undefined ? { snippet } : {}),
    });
  }
  return findings;
}

/** 1-based line number of an offset in `code`, by binary search over line starts. */
function lineFinder(code: string): (offset: number) => number {
  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === "\n") lineStarts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Scannable files under `dir`, skipping dependency and build folders. Counts folders it could not list. */
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".venv", "venv", "__pycache__", "target", "vendor"]);

function readDirEntries(dir: string, unreadable: string[]): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    // Accounted, not silent: the folder is recorded in `unreadable`, which the
    // result reports in its summary and reason (see analyzeServerSource).
    unreadable.push(dir);
  }
  return [];
}

function walkDir(dir: string, unreadable: string[], depth = 0): string[] {
  if (depth > 5) return [];
  const files: string[] = [];
  for (const entry of readDirEntries(dir, unreadable)) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkDir(fullPath, unreadable, depth + 1));
    else if (entry.isFile() && SCANNABLE_EXTENSIONS.has(path.extname(entry.name))) files.push(fullPath);
  }
  return files;
}

function computeRiskLevel(findings: StaticFinding[]): Exclude<StaticAnalysisResult["riskLevel"], "not-scanned"> {
  if (findings.some((f) => f.severity === "critical")) return "critical";
  if (findings.some((f) => f.severity === "high")) return "high";
  if (findings.some((f) => f.severity === "medium")) return "medium";
  return "clean";
}

/** A result for a server whose source was not read. */
export function notScanned(serverName: string, sourcePath: string, reason: string): StaticAnalysisResult {
  return {
    serverName,
    sourcePath,
    scanned: false,
    findings: [],
    summary: `Not scanned: ${reason}. Runtime monitoring only.`,
    riskLevel: "not-scanned",
    reason,
  };
}

function scanAllFiles(filesToScan: readonly string[], unreadable: string[]): { findings: StaticFinding[]; incomplete: string[]; scannedCount: number } {
  const findings: StaticFinding[] = [];
  const incomplete: string[] = [];
  let scannedCount = 0;
  for (const file of filesToScan) {
    const scan = scanFile(file);
    if (scan === null) {
      unreadable.push(file);
      continue;
    }
    scannedCount += 1;
    if (!scan.complete) incomplete.push(file);
    findings.push(...scan.findings);
  }
  return { findings, incomplete, scannedCount };
}

function buildStaticSummary(
  scannedCount: number,
  riskLevel: Exclude<StaticAnalysisResult["riskLevel"], "not-scanned">,
  findings: readonly StaticFinding[],
  extra: { unreadable: number; incomplete: number },
): string {
  const count = (sev: StaticFinding["severity"]) => findings.filter((f) => f.severity === sev).length;
  const riskPart =
    riskLevel === "clean"
      ? "No security concerns found."
      : `Found ${(["critical", "high", "medium"] as const).filter((s) => count(s) > 0).map((s) => `${count(s)} ${s}`).join(", ")} risk(s).`;
  const notes = [
    count("info") > 0 ? `${count("info")} external URL(s) noted.` : "",
    extra.unreadable > 0 ? `${extra.unreadable} file(s) or folder(s) could not be read and were not scanned.` : "",
    extra.incomplete > 0 ? `${extra.incomplete} file(s) took longer than ${FILE_SCAN_BUDGET_MS / 1000} s and were only partly scanned.` : "",
  ].filter(Boolean);
  return [`Scanned ${scannedCount} file(s).`, riskPart, ...notes].join(" ");
}

/** Statically analyze an MCP server's source file or directory for risky capabilities. */
export function analyzeServerSource(serverName: string, sourcePath: string): StaticAnalysisResult {
  const stat = statSourceTarget(serverName, sourcePath);
  if ("scanned" in stat) return stat;
  const unreadable: string[] = [];
  const filesToScan = stat.isDirectory() ? walkDir(sourcePath, unreadable) : [sourcePath];
  const { findings, incomplete, scannedCount } = scanAllFiles(filesToScan, unreadable);
  if (scannedCount === 0) {
    const why = filesToScan.length === 0 ? "no source files found" : `none of the ${filesToScan.length} source file(s) could be read`;
    return notScanned(serverName, sourcePath, why);
  }
  const severityOrder = { critical: 0, high: 1, medium: 2, info: 3 };
  findings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  const riskLevel = computeRiskLevel(findings);
  return {
    serverName,
    sourcePath,
    scanned: true,
    findings,
    summary: buildStaticSummary(scannedCount, riskLevel, findings, { unreadable: unreadable.length, incomplete: incomplete.length }),
    riskLevel,
    ...(unreadable.length > 0 ? { reason: `not read: ${unreadable.slice(0, 5).join(", ")}${unreadable.length > 5 ? ", ..." : ""}` } : {}),
    ...(incomplete.length > 0 ? { incompleteFiles: incomplete } : {}),
  };
}


function statSourceTarget(serverName: string, sourcePath: string): fs.Stats | StaticAnalysisResult {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(sourcePath);
  } catch {
    return notScanned(serverName, sourcePath, `${sourcePath} was not found`);
  }
  if (!stat.isDirectory() && !SCANNABLE_EXTENSIONS.has(path.extname(sourcePath))) {
    return notScanned(serverName, sourcePath, `${path.basename(sourcePath)} is not a source file the scanner reads`);
  }
  return stat;
}
