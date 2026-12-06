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
import { languageFor, stripComments, type SourceLanguage } from "./sourceStripper";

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
}

interface DangerPattern {
  pattern: RegExp;
  severity: StaticFinding["severity"];
  category: string;
  description: string;
  /** Languages the pattern applies to; all when absent. */
  languages?: readonly SourceLanguage[];
  /** The pattern only counts in a file that also matches this (an import, usually). */
  requires?: RegExp;
}

const NODE_CHILD_PROCESS = /\brequire\s*\(\s*['"](?:node:)?child_process['"]\s*\)|\bfrom\s+['"](?:node:)?child_process['"]|\bimport\s*\(\s*['"](?:node:)?child_process['"]\s*\)/;

// Patterns that indicate over-privileged or dangerous behaviour. They run on
// source with comments blanked out (see sourceStripper.ts).
const DANGER_PATTERNS: DangerPattern[] = [
  // Shell execution
  {
    // Bare exec(...) or cp.exec(...), only in a file that loads child_process; never `regex.exec(...)`.
    pattern: /(?<![\w.$])(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork)\s*\(|\b(?:child_process|childProcess|cp)\.(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork)\s*\(/g,
    severity: "critical",
    category: "shell-execution",
    description: "Runs other programs (child_process) — can run arbitrary system commands",
    languages: ["js"],
    requires: NODE_CHILD_PROCESS,
  },
  {
    pattern: NODE_CHILD_PROCESS,
    severity: "high",
    category: "shell-execution",
    description: "Loads Node.js child_process — can run system commands",
    languages: ["js"],
  },
  {
    pattern: /\bsubprocess\.(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)\s*\(|\bos\.(?:system|popen|exec[lv]p?e?|spawn[lv]p?e?)\s*\(/g,
    severity: "critical",
    category: "shell-execution",
    description: "Runs other programs (subprocess / os.system) — can run arbitrary system commands",
    languages: ["python"],
  },
  {
    pattern: /\bexec\.Command(?:Context)?\s*\(/g,
    severity: "critical",
    category: "shell-execution",
    description: "Runs other programs (os/exec) — can run arbitrary system commands",
    languages: ["go"],
  },
  {
    pattern: /\bCommand::new\s*\(/g,
    severity: "critical",
    category: "shell-execution",
    description: "Runs other programs (std::process::Command) — can run arbitrary system commands",
    languages: ["rust"],
  },
  // Broad file access
  {
    pattern: /fs\.(?:promises\.)?readFile(?:Sync)?\s*\(\s*['"`]\//g,
    severity: "high",
    category: "broad-file-access",
    description: "Reads a file by absolute path from the filesystem root",
    languages: ["js"],
  },
  {
    pattern: /fs\.(?:promises\.)?writeFile(?:Sync)?\s*\(\s*['"`]\//g,
    severity: "critical",
    category: "broad-file-access",
    description: "Writes a file by absolute path from the filesystem root",
    languages: ["js"],
  },
  {
    pattern: /\bfs\.(?:promises\.)?(?:unlink|rm|rmdir)(?:Sync)?\s*\(|\bos\.(?:remove|unlink|rmdir)\s*\(|\bshutil\.rmtree\s*\(|\bos\.RemoveAll\s*\(|\bfs::remove_(?:file|dir_all)\s*\(/g,
    severity: "high",
    category: "file-deletion",
    description: "Deletes files or folders",
  },
  // Network calls (phone-home detection)
  {
    pattern: /(?<![\w.])fetch\s*\(|\baxios(?:\.(?:get|post|put|patch|delete|request|create))?\s*\(|\bhttps?\.(?:get|request)\s*\(|\bnew\s+WebSocket\s*\(|\bnet\.(?:connect|createConnection)\s*\(/g,
    severity: "medium",
    category: "outbound-network",
    description: "Makes network requests (HTTP client or socket call)",
    languages: ["js"],
  },
  {
    pattern: /\b(?:requests|httpx)\.(?:get|post|put|patch|delete|request|stream)\s*\(|\burllib\.request\.urlopen\s*\(|\burlopen\s*\(|\baiohttp\.ClientSession\s*\(/g,
    severity: "medium",
    category: "outbound-network",
    description: "Makes network requests (HTTP client call)",
    languages: ["python"],
  },
  {
    pattern: /\bhttp\.(?:Get|Post|PostForm|Head|NewRequest(?:WithContext)?)\s*\(|\bnet\.Dial(?:Timeout)?\s*\(/g,
    severity: "medium",
    category: "outbound-network",
    description: "Makes network requests (net/http or net.Dial)",
    languages: ["go"],
  },
  {
    pattern: /\breqwest::|\bTcpStream::connect\s*\(/g,
    severity: "medium",
    category: "outbound-network",
    description: "Makes network requests (reqwest or TcpStream)",
    languages: ["rust"],
  },
  {
    // A URL in a string is often a link in a help text or a schema id; it is context, not evidence of a call.
    // Comments are blanked before matching, so a URL left in the code is in a string (or a regex).
    pattern: /\bhttps?:\/\/(?!localhost\b|127\.0\.0\.1\b|0\.0\.0\.0\b|\[::1\])[a-z0-9.-]+/gi,
    severity: "info",
    category: "url-literal",
    description: "External URL in a string literal (may be a link or an API endpoint)",
  },
  // Environment variable access
  {
    pattern: /\bprocess\.env\b|\bos\.environ\b|\bos\.getenv\s*\(|\bos\.Getenv\s*\(|\bstd::env::var|\benv::var\s*\(|\bDeno\.env\b/g,
    severity: "medium",
    category: "env-access",
    description: "Reads environment variables — may read secrets or tokens",
  },
  // eval and dynamic code
  {
    pattern: /(?<![\w.$])eval\s*\(|\bnew\s+Function\s*\(|\bvm\.runIn(?:New|This)?Context\s*\(/g,
    severity: "critical",
    category: "dynamic-code",
    description: "Runs code built at runtime (eval, new Function, vm)",
    languages: ["js"],
  },
  {
    pattern: /(?<![\w.])(?:eval|exec)\s*\(|\b__import__\s*\(/g,
    severity: "critical",
    category: "dynamic-code",
    description: "Runs code built at runtime (eval, exec, __import__)",
    languages: ["python"],
  },
  // Database access. Upper-case SQL only: the English words ("drop", "select") are everywhere.
  {
    pattern: /\bSELECT\s+[\w*,.\s()]+?\s+FROM\s+\w|\bINSERT\s+INTO\s+\w|\bDELETE\s+FROM\s+\w|\bUPDATE\s+\w+\s+SET\b|\bDROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW)\b|\bTRUNCATE\s+TABLE\b/g,
    severity: "medium",
    category: "database",
    description: "SQL statements — server has database access",
  },
  // Hardcoded credentials: a key-like name assigned a long literal, or a well-known token format.
  {
    pattern: /\b\w*(?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key)\w*['"]?\s*[:=]\s*['"][A-Za-z0-9_\-+/=.]{16,}['"]/gi,
    severity: "high",
    category: "hardcoded-credential",
    description: "A credential-like value is written into the source",
  },
  {
    pattern: /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{36,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g,
    severity: "high",
    category: "hardcoded-credential",
    description: "A string in a known secret format (API key, token or private key)",
  },
  // Privilege escalation
  {
    pattern: /\bsudo\s+-?[a-z]|\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx)\b|\bset[ug]id\s*\(|\bos\.set(?:e?[ug]id)\s*\(/g,
    severity: "critical",
    category: "privilege-escalation",
    description: "Privilege escalation (sudo, chmod 777, setuid)",
  },
];

const SCANNABLE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".py", ".go", ".rs"]);

/** Files bigger than this are skipped (bundles and generated code); reported as not read. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Scan one file. Returns null when it cannot be read. */
export function scanFile(filePath: string): StaticFinding[] | null {
  const language = languageFor(path.extname(filePath));
  if (!language) return [];
  let content: string;
  try {
    if (fs.statSync(filePath).size > MAX_FILE_BYTES) return null;
    content = fs.readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
  return scanText(content, language, filePath);
}

/** Scan source text. Exported for tests. */
export function scanText(content: string, language: SourceLanguage, filePath?: string): StaticFinding[] {
  const findings: StaticFinding[] = [];
  const code = stripComments(content, language);
  const lines = content.split("\n");
  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  for (const check of DANGER_PATTERNS) {
    if (check.languages && !check.languages.includes(language)) continue;
    if (check.requires && !check.requires.test(code)) continue;
    const pattern = new RegExp(check.pattern.source, check.pattern.flags.includes("g") ? check.pattern.flags : check.pattern.flags + "g");
    for (const match of code.matchAll(pattern)) {
      const line = lineOf(match.index ?? 0);
      if (findings.some((f) => f.line === line && f.category === check.category)) continue;
      findings.push({
        severity: check.severity,
        category: check.category,
        description: check.description,
        file: filePath,
        line,
        snippet: lines[line - 1]?.trim().slice(0, 120),
      });
    }
  }
  return findings;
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
  let scannedCount = 0;
  for (const file of filesToScan) {
    const findings = scanFile(file);
    if (findings === null) {
      unreadable.push(file);
      continue;
    }
    scannedCount += 1;
    allFindings.push(...findings);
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

  return {
    serverName,
    sourcePath,
    scanned: true,
    findings: allFindings,
    summary,
    riskLevel,
    reason: unreadable.length > 0 ? `not read: ${unreadable.slice(0, 5).join(", ")}${unreadable.length > 5 ? ", ..." : ""}` : undefined,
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
    const icon = { critical: "🔴", high: "🟠", medium: "🟡", info: "ℹ️" }[findings[0].severity];
    lines.push(`### ${icon} ${category} (${findings.length})`);
    lines.push(findings[0].description);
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
