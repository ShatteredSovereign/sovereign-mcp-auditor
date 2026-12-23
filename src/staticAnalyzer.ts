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
import { languageFor, stripSource, type SourceLanguage } from "./sourceStripper";
import { COMBINATION_LINE_SPAN, COMBINATION_RULES, DANGER_PATTERNS } from "./staticRules";

export interface StaticFinding {
  /** `info` findings are context (a URL in a string, say) and do not raise the risk level. */
  severity: "critical" | "high" | "medium" | "info";
  category: string;
  description: string;
  file?: string;
  line?: number;
  snippet?: string;
}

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
    if (fs.statSync(filePath).size > MAX_FILE_BYTES) return null;
    content = fs.readFileSync(filePath, "utf-8");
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
export function scanSource(content: string, language: SourceLanguage, filePath?: string, budgetMs = FILE_SCAN_BUDGET_MS): TextScan {
  const deadline = performance.now() + budgetMs;
  const { code, codeWithoutStrings } = stripSource(content, language);
  const lines = content.split("\n");
  const lineOf = lineFinder(code);
  const findings: StaticFinding[] = [];
  const seen = new Set<string>();
  const add = (finding: Omit<StaticFinding, "file" | "snippet">): void => {
    const key = `${finding.category}:${finding.line ?? 0}`;
    if (seen.has(key)) return;
    seen.add(key);
    const snippet = finding.line ? lines[finding.line - 1]?.trim().slice(0, 120) : undefined;
    findings.push({ ...finding, ...(filePath !== undefined ? { file: filePath } : {}), ...(snippet !== undefined ? { snippet } : {}) });
  };

  for (const check of DANGER_PATTERNS) {
    if (performance.now() > deadline) return { findings: combine(findings, filePath), complete: false };
    if (check.languages && !check.languages.includes(language)) continue;
    if (check.requires && !check.requires.test(code)) continue;
    const pattern = new RegExp(check.pattern.source, check.pattern.flags.includes("g") ? check.pattern.flags : check.pattern.flags + "g");
    let kept = 0;
    let matches = 0;
    const target = check.ignoreStrings ? codeWithoutStrings : code;
    for (const match of target.matchAll(pattern)) {
      if (++matches % 256 === 0 && performance.now() > deadline) return { findings: combine(findings, filePath), complete: false };
      if (check.validate && !check.validate(match)) continue;
      const before = findings.length;
      add({ severity: check.severity, category: check.category, description: check.description, line: lineOf(match.index ?? 0) });
      if (findings.length > before && ++kept >= MAX_FINDINGS_PER_RULE) break;
    }
  }
  return { findings: combine(findings, filePath), complete: true };
}

/** Signal-only categories: inputs to combinations, never reported themselves. */
const SIGNAL_ONLY = new Set(DANGER_PATTERNS.filter((p) => p.signalOnly).map((p) => p.category));

/** Add the combination findings, then drop the signal-only ones. */
function combine(findings: StaticFinding[], filePath?: string): StaticFinding[] {
  return withCombinations(findings, filePath).filter((f) => !SIGNAL_ONLY.has(f.category));
}

/** Add one finding per {@link COMBINATION_RULES} entry whose two signals occur within {@link COMBINATION_LINE_SPAN} lines. */
function withCombinations(findings: StaticFinding[], filePath?: string): StaticFinding[] {
  const linesOf = (category: string): number[] => findings.filter((f) => f.category === category).map((f) => f.line ?? 0);
  for (const rule of COMBINATION_RULES) {
    const [a, b] = rule.all.map(linesOf);
    // At most MAX_FINDINGS_PER_RULE lines each, so the pairwise check stays small.
    const line = a && b ? a.find((x) => b.some((y) => Math.abs(x - y) <= COMBINATION_LINE_SPAN)) : undefined;
    if (line === undefined) continue;
    const snippet = findings.find((f) => f.category === rule.all[0] && f.line === line)?.snippet;
    findings.push({ severity: rule.severity, category: rule.category, description: rule.description, ...(filePath !== undefined ? { file: filePath } : {}), line, ...(snippet !== undefined ? { snippet } : {}) });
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
function walkDir(dir: string, unreadable: string[], depth = 0): string[] {
  if (depth > 5) return []; // Don't go too deep

  const files: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    unreadable.push(dir);
    return files;
  }
  for (const entry of entries) {
    if (["node_modules", ".git", "dist", "build", "out", ".venv", "venv", "__pycache__", "target", "vendor"].includes(entry.name)) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkDir(fullPath, unreadable, depth + 1));
    } else if (entry.isFile() && SCANNABLE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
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

export function analyzeServerSource(serverName: string, sourcePath: string): StaticAnalysisResult {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(sourcePath);
  } catch {
    return notScanned(serverName, sourcePath, `${sourcePath} was not found`);
  }
  if (!stat.isDirectory() && !SCANNABLE_EXTENSIONS.has(path.extname(sourcePath))) {
    return notScanned(serverName, sourcePath, `${path.basename(sourcePath)} is not a source file the scanner reads`);
  }

  const unreadable: string[] = [];
  const filesToScan = stat.isDirectory() ? walkDir(sourcePath, unreadable) : [sourcePath];

  const allFindings: StaticFinding[] = [];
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
    allFindings.push(...scan.findings);
  }
  if (scannedCount === 0) {
    const why = filesToScan.length === 0 ? "no source files found" : `none of the ${filesToScan.length} source file(s) could be read`;
    return notScanned(serverName, sourcePath, why);
  }

  // Sort by severity
  const severityOrder = { critical: 0, high: 1, medium: 2, info: 3 };
  allFindings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  const riskLevel = computeRiskLevel(allFindings);
  const count = (severity: StaticFinding["severity"]) => allFindings.filter((f) => f.severity === severity).length;

  let summary = `Scanned ${scannedCount} file(s). `;
  if (riskLevel === "clean") {
    summary += "No security concerns found.";
  } else {
    const parts: string[] = [];
    for (const severity of ["critical", "high", "medium"] as const) {
      if (count(severity) > 0) parts.push(`${count(severity)} ${severity}`);
    }
    summary += `Found ${parts.join(", ")} risk(s).`;
  }
  if (count("info") > 0) summary += ` ${count("info")} external URL(s) noted.`;
  if (unreadable.length > 0) summary += ` ${unreadable.length} file(s) or folder(s) could not be read and were not scanned.`;
  if (incomplete.length > 0) summary += ` ${incomplete.length} file(s) took longer than ${FILE_SCAN_BUDGET_MS / 1000} s and were only partly scanned.`;

  return {
    serverName,
    sourcePath,
    scanned: true,
    findings: allFindings,
    summary,
    riskLevel,
    ...(unreadable.length > 0 ? { reason: `not read: ${unreadable.slice(0, 5).join(", ")}${unreadable.length > 5 ? ", ..." : ""}` } : {}),
    ...(incomplete.length > 0 ? { incompleteFiles: incomplete } : {}),
  };
}

export function formatFindingsAsMarkdown(result: StaticAnalysisResult): string {
  const lines: string[] = [];
  lines.push(`## Static Analysis — ${result.serverName}`);
  lines.push(`**Risk Level:** ${result.riskLevel.toUpperCase()}`);
  lines.push(`**Summary:** ${result.summary}`);
  lines.push("");

  if (!result.scanned) {
    lines.push(`_Not scanned${result.reason ? `: ${result.reason}` : ""}. Runtime monitoring only._`);
    return lines.join("\n");
  }

  if (result.findings.length === 0) {
    lines.push("✅ No security concerns detected in source code.");
    return lines.join("\n");
  }

  const byCategory = new Map<string, StaticFinding[]>();
  for (const f of result.findings) {
    if (!byCategory.has(f.category)) byCategory.set(f.category, []);
    byCategory.get(f.category)!.push(f);
  }

  for (const [category, findings] of byCategory) {
    const first = findings[0];
    if (!first) continue;
    const icon = { critical: "🔴", high: "🟠", medium: "🟡", info: "ℹ️" }[first.severity];
    lines.push(`### ${icon} ${category} (${findings.length})`);
    lines.push(first.description);
    for (const f of findings.slice(0, 3)) {
      if (f.file && f.line) {
        lines.push(`- \`${path.basename(f.file)}:${f.line}\` — \`${f.snippet ?? ""}\``);
      }
    }
    if (findings.length > 3) {
      lines.push(`- _...and ${findings.length - 3} more_`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
