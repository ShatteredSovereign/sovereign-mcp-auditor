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

function run(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

const WINDOWS_QUERY = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.ParentProcessId }";

/** Read the whole process table. Rejects when the platform's tool is missing or fails. */
export async function listProcesses(platform: NodeJS.Platform = process.platform): Promise<ProcessRow[]> {
  if (platform === "linux") return readLinuxTable();
  if (platform === "win32") return parsePidPairs(await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_QUERY]));
  return parsePidPairs(await run("ps", ["-A", "-o", "pid=,ppid="]));
}

/**
 * Map every process in `table` that is one of `roots` or descends from one of
 * them to that root. A process whose parent has exited is re-parented by the
 * OS (to init or nothing) and is no longer found: see the README limits.
 */
export function descendantsOf(roots: Iterable<number>, table: readonly ProcessRow[]): Map<number, number> {
  const children = new Map<number, number[]>();
  for (const { pid, ppid } of table) {
    if (pid === ppid) continue; // Windows' System Idle Process is its own parent.
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  const owner = new Map<number, number>();
  for (const root of roots) {
    const queue = [root];
    while (queue.length > 0) {
      const pid = queue.shift() as number;
      if (owner.has(pid)) continue;
      owner.set(pid, root);
      queue.push(...(children.get(pid) ?? []));
    }
  }
  return owner;
}
