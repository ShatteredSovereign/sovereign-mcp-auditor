/**
 * @file staticRules.ts
 * @description The static analyzer's rules: what each pattern means and how
 * severe it is. Kept apart from the scanning loop (staticAnalyzer.ts) so the
 * table can be read, reviewed and tested on its own; staticRules.redos.test.ts
 * runs every pattern here on hostile input under a time budget.
 *
 * Rules on patterns: no two quantifiers that can match the same text next to
 * each other or nested, bound every repeat that a hostile file can stretch,
 * and anchor on a literal where possible. Every pattern must keep linear time.
 */

/** Severity level of a static security finding. */
export type StaticSeverity = "critical" | "high" | "medium" | "info";
import type { SourceLanguage } from "./sourceStripper";
import { looksLikeHardcodedSecret } from "./valueEntropy";

/** One rule: a pattern over comment-free source and what a match means. */
export interface DangerPattern {
  pattern: RegExp;
  severity: StaticSeverity;
  category: string;
  description: string;
  /** Languages the pattern applies to; all when absent. */
  languages?: readonly SourceLanguage[];
  /** The pattern only counts in a file that also matches this (an import, usually). */
  requires?: RegExp;
  /** Not reported on its own: only an input to {@link COMBINATION_RULES}. */
  signalOnly?: boolean;
  /** Run against source with string literal bodies blanked out (keeps template/f-string expressions). */
  ignoreStrings?: boolean;
  /** Optional post-match filter for rules that need structural validation beyond regex. */
  validate?: (match: RegExpExecArray) => boolean;
}

export const NODE_CHILD_PROCESS = /\brequire\s*\(\s*['"](?:node:)?child_process['"]\s*\)|\bfrom\s+['"](?:node:)?child_process['"]|\bimport\s*\(\s*['"](?:node:)?child_process['"]\s*\)/;

/** True when a file imports or calls a shell/process execution API in any supported language. */
export const SHELL_EXECUTION_PRESENT = /\b(?:child_process|subprocess|os\.(?:system|popen|exec[lv]p?e?|spawn[lv]p?e?)|os\/exec|std::process::Command|Command::new)\b/;

// Patterns that indicate over-privileged or dangerous behaviour. They run on
// source with comments blanked out (see sourceStripper.ts).
export const DANGER_PATTERNS: readonly DangerPattern[] = [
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
  // eval and dynamic code (code-only: ignore string literal bodies, keep template/f-string expressions)
  {
    pattern: /(?<![\w.$])eval\s*\(|\bnew\s+Function\s*\(|\bvm\.runIn(?:New|This)?Context\s*\(/g,
    severity: "critical",
    category: "dynamic-code",
    description: "Runs code built at runtime (eval, new Function, vm)",
    languages: ["js"],
    ignoreStrings: true,
  },
  {
    pattern: /(?<![\w.])(?:eval|exec|compile)\s*\(|\b__import__\s*\(/g,
    severity: "critical",
    category: "dynamic-code",
    description: "Runs code built at runtime (eval, exec, compile, __import__)",
    languages: ["python"],
    ignoreStrings: true,
  },
  // Database access. Upper-case SQL only: the English words ("drop", "select") are everywhere.
  {
    // The column list is bounded and has no quantifier on either side that can
    // match the same blanks: `\s+[\w\s…]+?\s+` backtracked cubically, so 10,000
    // spaces after SELECT took minutes.
    pattern: /\bSELECT\s[\w*,.\s()]{0,1000}?\sFROM\s+\w|\bINSERT\s+INTO\s+\w|\bDELETE\s+FROM\s+\w|\bUPDATE\s+\w{1,128}\s+SET\b|\bDROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW)\b|\bTRUNCATE\s+TABLE\b/g,
    severity: "medium",
    category: "database",
    description: "SQL statements — server has database access",
  },
  // Hardcoded credentials: a key-like name assigned a secret-shaped literal, or a well-known token format.
  {
    // The name around the keyword is bounded: unbounded `\w*` on both sides was
    // quadratic on a long identifier full of keywords ("tokentoken…").
    pattern: /\b\w{0,64}?(?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key)\w{0,64}['"]?\s*[:=]\s*['"]([A-Za-z0-9_\-+/=.]{16,512})['"]/gi,
    severity: "high",
    category: "hardcoded-credential",
    description: "A credential-like value is written into the source",
    validate: (match) => looksLikeHardcodedSecret(match[1] ?? ""),
  },
  {
    pattern: /\b(?:sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|phc_[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
    severity: "high",
    category: "hardcoded-credential",
    description: "A string in a known secret format (API key, token or private key)",
  },
  // Privilege escalation: direct API calls (code-only) and shell/process execution contexts.
  {
    pattern: /\b(?:process\.|os\.)?set(?:e?[ug]id|re[ug]id|res[ug]id)\s*\(|\b(?:fs\.(?:promises\.)?chmod(?:Sync)?|os\.chmod)\s*\([^)\n]{0,200},\s*(?:0o?[2467]?777|0o?[462][0-7]{3}|['"][ugoas]*\+[rwx]*s)/g,
    severity: "critical",
    category: "privilege-escalation",
    description: "Privilege escalation (setuid/setgid or world-writable/setuid chmod)",
    ignoreStrings: true,
  },
  {
    pattern: /(?<![\w.$])(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork|subprocess\.(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|os\.(?:system|popen|exec[lv]p?e?|spawn[lv]p?e?)|exec\.Command(?:Context)?|Command::new)\s*\([^);]{0,160}['"`][^'"`\n]{0,120}(?:\b(?:sudo|pkexec|doas)\b|\bsu\s+(?:-\s|-[a-z]|root\b)|\bchmod\s+(?:-R\s+)?(?:0?[2467]?777|a\+rwx|[ugo]*\+s|0?[46][0-7]{3})\b)/g,
    severity: "critical",
    category: "privilege-escalation",
    description: "Privilege escalation in a command execution call (sudo, su, pkexec, chmod)",
  },
  {
    // Command string assigned to a variable/array/return in a file that runs processes; avoids docstrings and install hints.
    pattern: /(?:(?:[=(,[]\s*|\breturn\s+)['"`]\s*|(?:&&|\|\||[;|])\s*)(?:(?:sudo|pkexec|doas)\s+-?[a-z]|su\s+(?:-\s|-[a-z]|root\b)|chmod\s+(?:-R\s+)?(?:0?[2467]?777|a\+rwx|[ugo]*\+s|0?[46][0-7]{3})\b)/g,
    severity: "critical",
    category: "privilege-escalation",
    description: "Privilege escalation command string in a file that executes processes (sudo, su, pkexec, chmod)",
    requires: SHELL_EXECUTION_PRESENT,
  },
  // Obfuscation: ways to reach the capabilities above without writing their names.
  {
    // A module name that is not one plain string literal: built by concatenation,
    // read from a variable, decoded, or written with escapes ("\x63hild_process").
    // Also a bare reference to `require` (aliasing it) and Node's module internals.
    // The blanks after `(` sit inside the lookahead: outside it, `\s*` could give
    // one back and the lookahead would see ` "fs"` as not a literal.
    pattern: /(?<![\w.$])(?:require|import)\s*\((?!\s*(?:(?:'[^'\\\n]{0,300}'|"[^"\\\n]{0,300}"|`[^`\\$\n]{0,300}`)\s*[,)]|\)))|(?:[=:(,?]|\breturn)\s*require\s*(?=[;,)}\n])|\bprocess\.(?:mainModule|binding|_linkedBinding)\b|\bModule\._load\s*\(|\bmodule\.constructor\b/g,
    severity: "medium",
    category: "dynamic-module",
    description: "Loads a module whose name is computed at runtime, or takes a reference to require — a way to load child_process without naming it",
    languages: ["js"],
  },
  {
    // A member name built from a string literal at runtime (`cp["ex" + "ec"]`,
    // `globalThis["req" + "uire"]`, `` cp[`ex${x}`] ``), or a Node global looked up
    // by a computed name. The bracket must follow a name (not a keyword such as
    // `return`), `)` or `]`, so array literals and computed object keys do not count. Plain `obj[key]` is not
    // reported: it is everywhere.
    pattern: /(?:(?<![\w$])(?!(?:return|typeof|case|in|of|yield|await|void|delete|throw|else|do)\b)[\w$]{1,64}|[)\]])\s*\[\s*(?:(['"`])[^'"`\n]{0,64}\1\s*\+|`[^`\n]{0,64}\$\{)|\b(?:globalThis|global|process)\s*\[\s*(?!\d)/g,
    severity: "medium",
    category: "obfuscated-call",
    description: "Builds a property name from strings at runtime, or looks up a global by a computed name — a way to hide exec, spawn or require",
    languages: ["js"],
  },
  {
    pattern: /\bgetattr\s*\(\s*[\w.]{1,100}\s*,(?!\s*['"]\w{1,64}['"]\s*[,)])|\bimportlib\.import_module\s*\((?!\s*['"][\w.]{1,128}['"]\s*\))/g,
    severity: "medium",
    category: "obfuscated-call",
    description: "Looks up an attribute or module by a computed name — a way to hide os.system or subprocess",
    languages: ["python"],
  },
  {
    // A call shaped like child_process's, on any object. Alone it means nothing
    // (the object may be anything); next to a module loaded by a computed name it
    // is how a hidden child_process gets used.
    pattern: /\.(?:execSync|execFileSync|execFile|spawnSync|spawn|fork)\s*\(|\.exec\s*\(\s*['"`]/g,
    severity: "medium",
    category: "process-call",
    description: "Calls exec, spawn or fork on an object",
    languages: ["js"],
    signalOnly: true,
  },
  {
    pattern: /\bBuffer\.from\s*\([^)\n]{0,500}?,\s*['"](?:base64|base64url|hex)['"]\s*\)|\batob\s*\(|\bString\.fromCharCode\s*\(/g,
    severity: "medium",
    category: "encoded-data",
    description: "Decodes base64, hex or character codes at runtime — can hide module names, URLs or code",
    languages: ["js"],
  },
  {
    pattern: /\bbase64\.(?:b64|b32|b16|b85|a85|urlsafe_b64)decode\s*\(|\bbytes\.fromhex\s*\(|\bcodecs\.decode\s*\(/g,
    severity: "medium",
    category: "encoded-data",
    description: "Decodes base64 or hex at runtime — can hide module names, URLs or code",
    languages: ["python"],
  },
];

/** A finding added when a file has findings in both of `all` within {@link COMBINATION_LINE_SPAN} lines of each other. */
export interface CombinationRule {
  readonly all: readonly [string, string];
  readonly severity: StaticSeverity;
  readonly category: string;
  readonly description: string;
}

/**
 * How close two signals must be to count as one technique. Big bundles hold
 * every kind of code somewhere; hiding a module name puts the pieces together.
 */
export const COMBINATION_LINE_SPAN = 10;

/**
 * Signals that are weak alone but strong together: decoding data and loading a
 * module by a computed name a few lines apart is how a module name is hidden.
 */
export const COMBINATION_RULES: readonly CombinationRule[] = [
  {
    all: ["dynamic-module", "process-call"],
    severity: "high",
    category: "obfuscation",
    description: "Loads a module by a computed name and calls exec or spawn close by — a common way to use child_process without naming it",
  },
  {
    all: ["dynamic-module", "encoded-data"],
    severity: "high",
    category: "obfuscation",
    description: "Decodes data and loads a module by a computed name close together — a common way to hide child_process",
  },
  {
    all: ["dynamic-module", "obfuscated-call"],
    severity: "high",
    category: "obfuscation",
    description: "Loads a module by a computed name and builds method or global names at runtime close together — a common way to hide exec or spawn",
  },
  {
    all: ["obfuscated-call", "encoded-data"],
    severity: "high",
    category: "obfuscation",
    description: "Decodes data and builds method or global names at runtime close together — a common way to hide os.system, exec or spawn",
  },
];
