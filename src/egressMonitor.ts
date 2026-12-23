/**
 * Sovereign MCP Auditor — Network Egress Monitor
 *
 * Detects when a declared-local MCP server makes outbound network calls.
 * "Local" means: runs via stdio, no declared remote endpoint.
 *
 * Strategy: every few seconds, list established TCP connections (`netstat` on
 * Windows, `lsof` on macOS, `ss` on Linux) and the process table (see
 * processTree.ts), and flag connections to non-private addresses made by a
 * registered server process or any of its descendants (the node process an
 * `npx` launcher starts, a worker it spawns). The proxy reports the real
 * server's process id when it starts, and the extension registers it with
 * {@link registerServerPid}.
 *
 * Both listings run as child processes without blocking the extension host.
 * What is not covered is listed in the README: UDP, connections shorter than
 * the polling interval, other users' processes, and descendants whose parent
 * exited before the poll.
 */

import { execFile } from "child_process";
import * as os from "os";
import { descendantsOf, listProcesses, type ProcessRow } from "./processTree";

export interface EgressEvent {
  timestamp: string;
  serverName: string;
  pid: number;
  remoteAddress: string;
  remotePort: number;
  protocol: "tcp" | "udp";
  verdict: "allowed" | "flagged";
  reason?: string;
  /** True when the connection came from a child process of the server rather than the server process itself. */
  viaChild?: boolean;
}

export interface EgressMonitorState {
  active: boolean;
  monitoredPids: Map<string, number>; // serverName -> pid
  events: EgressEvent[];
  flaggedServers: Set<string>;
}

// Addresses considered local — egress to these is not flagged
const LOCAL_ADDRESSES = new Set([
  "127.0.0.1",
  "::1",
  "0.0.0.0",
  "localhost",
]);

// Ports that are expected (DNS, MDNS) — we watch but don't always flag
const EXPECTED_PORTS = new Set([53, 5353]);

let _state: EgressMonitorState = {
  active: false,
  monitoredPids: new Map(),
  events: [],
  flaggedServers: new Set(),
};

let _pollInterval: ReturnType<typeof setInterval> | null = null;
let _onEgressFlagged: ((event: EgressEvent) => void) | null = null;

/** One established TCP connection and the process that owns it. */
export interface Connection {
  readonly pid: number;
  readonly remote: string;
  readonly port: number;
  readonly proto: "tcp";
}

/** Split `host:port` (IPv6 hosts may be bracketed) at the last colon. */
function splitHostPort(value: string): { remote: string; port: number } | null {
  const lastColon = value.lastIndexOf(":");
  if (lastColon <= 0) return null;
  const port = Number.parseInt(value.slice(lastColon + 1), 10);
  return Number.isNaN(port) ? null : { remote: value.slice(0, lastColon), port };
}

/** Parse `netstat -ano -p TCP` (Windows). */
export function parseNetstat(output: string): Connection[] {
  const results: Connection[] = [];
  for (const line of output.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    // Proto, LocalAddr, ForeignAddr, State, PID
    if (parts.length < 5 || parts[0] !== "TCP" || parts[3] !== "ESTABLISHED") continue;
    const pid = Number.parseInt(parts[4] ?? "", 10);
    const peer = splitHostPort(parts[2] ?? "");
    if (!peer || Number.isNaN(pid)) continue;
    results.push({ pid, ...peer, proto: "tcp" });
  }
  return results;
}

/** Parse `lsof -i TCP -n -P -s TCP:ESTABLISHED` (macOS). */
export function parseLsof(output: string): Connection[] {
  const results: Connection[] = [];
  for (const line of output.split(/\r?\n/).slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 9) continue;
    const pid = Number.parseInt(parts[1] ?? "", 10);
    // NAME field: "192.168.1.1:52341->10.0.0.1:443"
    const name = parts.find((part) => part.includes("->")) ?? "";
    const peer = splitHostPort(name.slice(name.indexOf("->") + 2));
    if (!name || !peer || Number.isNaN(pid)) continue;
    results.push({ pid, ...peer, proto: "tcp" });
  }
  return results;
}

/** Parse `ss -tnpH state established` or `ss -tnp` (Linux). */
export function parseSs(output: string): Connection[] {
  const results: Connection[] = [];
  for (const line of output.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5 || parts[0] === "State") continue;
    // With a state column: State Recv-Q Send-Q Local Peer Process; without (state filter): Recv-Q Send-Q Local Peer Process
    const offset = /^\d+$/.test(parts[0] ?? "") ? 0 : 1;
    if (offset === 1 && parts[0] !== "ESTAB") continue;
    const peer = splitHostPort(parts[3 + offset] ?? "");
    const processes = parts.slice(4 + offset).join(" ");
    if (!peer) continue;
    // A socket shared by several processes lists each: users:(("node",pid=1,fd=3),("node",pid=2,fd=3))
    for (const match of processes.matchAll(/pid=(\d+)/g)) {
      results.push({ pid: Number(match[1]), ...peer, proto: "tcp" });
    }
  }
  return results;
}

function run(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    // lsof exits 1 when it finds nothing; its output is still the answer.
    execFile(file, args, { timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (_err, stdout) => resolve(stdout ?? ""));
  });
}

/**
 * List established TCP connections with their owning process, without
 * blocking the extension host. Returns [] if the tool is missing.
 */
export async function listConnections(platform: NodeJS.Platform = os.platform()): Promise<Connection[]> {
  try {
    if (platform === "win32") return parseNetstat(await run("netstat", ["-ano", "-p", "TCP"]));
    if (platform === "darwin") return parseLsof(await run("lsof", ["-i", "TCP", "-n", "-P", "-s", "TCP:ESTABLISHED"]));
    return parseSs(await run("ss", ["-tnp"]));
  } catch {
    return [];
  }
}

/**
 * True when `address` is loopback, link-local or in a private range, so a
 * connection to it is not flagged as leaving the machine.
 *
 * Covers 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, IPv6 loopback,
 * unique-local (fc00::/7) and link-local (fe80::/10) addresses, and strips the
 * brackets `ss` puts around IPv6 peers.
 */
export function isLocalAddress(address: string): boolean {
  const addr = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (LOCAL_ADDRESSES.has(addr)) return true;
  if (addr.startsWith("::ffff:")) return isLocalAddress(addr.slice("::ffff:".length));
  if (/^(127|10)\./.test(addr) || addr.startsWith("192.168.") || addr.startsWith("169.254.")) return true;
  const second = /^172\.(\d{1,3})\./.exec(addr);
  if (second) {
    const octet = Number(second[1]);
    if (octet >= 16 && octet <= 31) return true;
  }
  return /^(fc|fd)[0-9a-f]{2}:/.test(addr) || /^fe[89ab][0-9a-f]:/.test(addr);
}

/** Where a poll gets its data; injected by tests. */
export interface PollSources {
  readonly connections: () => Promise<Connection[]>;
  readonly processes: () => Promise<ProcessRow[]>;
}

const systemSources: PollSources = { connections: () => listConnections(), processes: () => listProcesses() };

let _polling = false;

/**
 * Check connections once. Exported for tests. If the process table cannot be
 * read, only the registered processes themselves are matched.
 */
export async function pollOnce(sources: PollSources = systemSources): Promise<void> {
  if (!_state.active || _state.monitoredPids.size === 0 || _polling) return;
  _polling = true;
  try {
    const [connections, table] = await Promise.all([
      sources.connections(),
      sources.processes().catch(() => [] as ProcessRow[]),
    ]);
    const serverByRoot = new Map<number, string>();
    for (const [serverName, pid] of _state.monitoredPids) serverByRoot.set(pid, serverName);
    const owners = descendantsOf(serverByRoot.keys(), table);
    for (const root of serverByRoot.keys()) owners.set(root, root);

    const now = new Date().toISOString();
    for (const conn of connections) {
      const root = owners.get(conn.pid);
      if (root === undefined || isLocalAddress(conn.remote) || EXPECTED_PORTS.has(conn.port)) continue;
      recordFlag(serverByRoot.get(root) as string, conn, root !== conn.pid, now);
    }

    // Trim event log
    if (_state.events.length > 500) {
      _state.events = _state.events.slice(-500);
    }
  } finally {
    _polling = false;
  }
}

function recordFlag(serverName: string, conn: Connection, viaChild: boolean, now: string): void {
  // Avoid duplicate events (same server + remote in last 60s)
  const recentDupe = _state.events.find(
    (e) =>
      e.serverName === serverName &&
      e.remoteAddress === conn.remote &&
      e.remotePort === conn.port &&
      Date.now() - new Date(e.timestamp).getTime() < 60_000
  );
  if (recentDupe) return;

  const event: EgressEvent = {
    timestamp: now,
    serverName,
    pid: conn.pid,
    remoteAddress: conn.remote,
    remotePort: conn.port,
    protocol: conn.proto,
    verdict: "flagged",
    reason: `Local MCP server ${viaChild ? `(child process ${conn.pid}) ` : ""}connected to external address ${conn.remote}:${conn.port}`,
    viaChild,
  };
  _state.events.push(event);
  _state.flaggedServers.add(serverName);
  _onEgressFlagged?.(event);
}

export function startEgressMonitoring(
  onFlagged: (event: EgressEvent) => void,
  pollIntervalMs = 5000
): void {
  _state.active = true;
  _onEgressFlagged = onFlagged;

  if (_pollInterval) clearInterval(_pollInterval);
  _pollInterval = setInterval(() => void pollOnce(), pollIntervalMs);
}

export function stopEgressMonitoring(): void {
  _state.active = false;
  _onEgressFlagged = null;
  if (_pollInterval) {
    clearInterval(_pollInterval);
    _pollInterval = null;
  }
}

/** Watch the process `pid` as the server named `serverName`. */
export function registerServerPid(serverName: string, pid: number): void {
  _state.monitoredPids.set(serverName, pid);
}

/** Stop watching the server named `serverName`. */
export function unregisterServerPid(serverName: string): void {
  _state.monitoredPids.delete(serverName);
}

export function getEgressState(): Readonly<EgressMonitorState> {
  return _state;
}

export function getEgressEventsForServer(serverName: string): EgressEvent[] {
  return _state.events.filter((e) => e.serverName === serverName);
}

export function resetEgressState(): void {
  _polling = false;
  _state = {
    active: false,
    monitoredPids: new Map(),
    events: [],
    flaggedServers: new Set(),
  };
}
