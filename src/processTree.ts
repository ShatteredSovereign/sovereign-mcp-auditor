/**
 * @file processTree.ts
 * @description Which processes descend from a server's process, so network
 * connections made by its children count as the server's.
 *
 * `npx some-server` starts npm, which starts node, which may start more
 * processes; the connection usually comes from one of those, not from the pid
 * the proxy spawned. The process table comes from:
 *
 * - Linux: `/proc/<pid>/stat` (no extra process)
 * - macOS and other Unix: `ps -A -o pid=,ppid=`
 * - Windows: `Get-CimInstance Win32_Process` through PowerShell
 *
 * All of these list every user's processes; only the connection listing is
 * limited to the current user (see egressMonitor.ts).
 */

import { execFile } from "child_process";
import * as fs from "fs";

/** One row of the process table. */
export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
}

/** Parse lines of two integers, `pid ppid`, as printed by `ps -o pid=,ppid=` and the PowerShell query. */
export function parsePidPairs(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]) });
  }
  return rows;
}

/**
 * Parse the contents of `/proc/<pid>/stat`. The command name (field 2) is in
 * parentheses and may itself contain spaces or parentheses, so the fields are
 * read after the last `)`: state, then ppid.
 */
export function parseProcStat(text: string): ProcessRow | null {
  const close = text.lastIndexOf(")");
  const pid = Number.parseInt(text, 10);
  if (close < 0 || Number.isNaN(pid)) return null;
  const fields = text.slice(close + 1).trim().split(/\s+/);
  const ppid = Number(fields[1]);
  return Number.isInteger(ppid) ? { pid, ppid } : null;
}

function readLinuxTable(): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const row = parseProcStat(fs.readFileSync(`/proc/${name}/stat`, "utf-8"));
      if (row) rows.push(row);
    } catch {
      // The process exited while the table was being read.
    }
  }
  return rows;
}

/**
 * How long one process-table read may take before it is killed.
 *
 * Unix tools (ps) answer in milliseconds, so 5 s only ever catches a hang.
 * Get-CimInstance Win32_Process is different: PowerShell has to start and
 * load the CIM/WMI provider, which on a cold or loaded machine (a fresh GitHub
 * Actions Windows runner, a laptop just out of sleep) can take longer than 5 s
 * even though nothing is wrong. Killing it then silently drops every
 * grandchild from the egress monitor, so Windows gets a much larger budget. It
 * is still finite: a truly stuck PowerShell is killed, and the monitor's
 * single-flight guard means a slow read never stacks up polls.
 */
export const PROCESS_LIST_TIMEOUT_MS: Readonly<Record<"win32" | "default", number>> = { win32: 30_000, default: 5_000 };

/** Runs a program and resolves with its stdout; rejects on a non-zero exit, a missing tool or a timeout. */
export type ExecText = (file: string, args: readonly string[], timeoutMs: number) => Promise<string>;

const EXEC_MAX_BUFFER_BYTES = 8 * 1024 * 1024;

const execText: ExecText = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: EXEC_MAX_BUFFER_BYTES }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });

const WINDOWS_QUERY = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.ParentProcessId }";

/**
 * Read the whole process table. Rejects when the platform's tool is missing,
 * fails or times out. exec is injectable so tests can check the command and
 * its timeout without a slow machine.
 */
export async function listProcesses(platform: NodeJS.Platform = process.platform, exec: ExecText = execText): Promise<ProcessRow[]> {
  if (platform === "linux") return readLinuxTable();
  if (platform === "win32") {
    const args = ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_QUERY];
    return parsePidPairs(await exec("powershell.exe", args, PROCESS_LIST_TIMEOUT_MS.win32));
  }
  return parsePidPairs(await exec("ps", ["-A", "-o", "pid=,ppid="], PROCESS_LIST_TIMEOUT_MS.default));
}

/**
 * Map every process in `table` that is one of `roots` or descends from one of
 * them to that root. A process whose parent has exited is re-parented by the
 * OS (to init or nothing) and is no longer found: see the README limits.
 */
function buildChildIndex(table: readonly ProcessRow[]): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (const { pid, ppid } of table) {
    if (pid === ppid) continue;
    const list = children.get(ppid) ?? [];
    list.push(pid);
    children.set(ppid, list);
  }
  return children;
}

function markSubtree(root: number, children: Map<number, number[]>, owner: Map<number, number>): void {
  const queue = [root];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid === undefined || owner.has(pid)) continue;
    owner.set(pid, root);
    queue.push(...(children.get(pid) ?? []));
  }
}

/** Map every process descending from `roots` in `table` to its root PID. */
export function descendantsOf(roots: Iterable<number>, table: readonly ProcessRow[]): Map<number, number> {
  const children = buildChildIndex(table);
  const owner = new Map<number, number>();
  for (const root of roots) markSubtree(root, children, owner);
  return owner;
}
