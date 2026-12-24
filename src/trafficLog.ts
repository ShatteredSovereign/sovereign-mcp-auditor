/**
 * trafficLog.ts — Sovereign MCP Auditor
 *
 * In-memory ring buffer holding MCP traffic entries.
 * Thread-safe append, get, clear. Max 500 entries by default.
 */

export type CallStatus = "pending" | "success" | "error" | "timeout";

const DEFAULT_MAX_TRAFFIC_ENTRIES = 500;
const RADIX_BASE36 = 36;

/** One observed JSON-RPC request, response, or notification on an MCP connection. */
export interface McpTrafficEntry {
  id: string;
  timestamp: number;          // Unix ms
  server: string;             // server name
  method: string;             // JSON-RPC method (e.g. "tools/call")
  /** Side that started the exchange. Absent means "client" (entries from proxies before 0.2). */
  initiator?: "client" | "server";
  params?: unknown;           // request params
  result?: unknown;           // response result (success)
  error?: {                   // response error
    code: number;
    message: string;
    data?: unknown;
  };
  status: CallStatus;
  latencyMs?: number;         // undefined while pending
  requestRaw: string;         // raw JSON-RPC request string
  responseRaw?: string;       // raw JSON-RPC response string
}

/** Aggregated latency, success-rate, and error statistics for one MCP server. */
export interface ServerStats {
  name: string;
  totalCalls: number;
  successCount: number;
  errorCount: number;
  successRate: number;        // 0-1
  avgLatencyMs: number;
  p95LatencyMs: number;
  consecutiveErrors: number;
  lastErrorMessage?: string;
  lastCallTime?: number;
  baselineLatencyMs?: number; // computed after first 10 calls
}

/** Bounded in-memory ring buffer of observed MCP traffic entries and server statistics. */
export class TrafficLog {
  private entries: McpTrafficEntry[] = [];
  private maxEntries: number;
  private listeners: Array<(entry: McpTrafficEntry) => void> = [];

  constructor(maxEntries = DEFAULT_MAX_TRAFFIC_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  /** Add a new traffic entry. Returns the entry. */
  add(entry: McpTrafficEntry): McpTrafficEntry {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    // Notify listeners
    for (const listener of this.listeners) {
      try { listener(entry); } catch { /* a failing listener must not stop logging */ }
    }
    return entry;
  }

  /** Update an existing entry by id (e.g. when response arrives). */
  update(id: string, patch: Partial<McpTrafficEntry>): McpTrafficEntry | null {
    const entry = this.entries.find(e => e.id === id);
    if (!entry) return null;
    Object.assign(entry, patch);
    for (const listener of this.listeners) {
      try { listener(entry); } catch { /* a failing listener must not stop logging */ }
    }
    return entry;
  }

  /** Get all entries, newest first. */
  getAll(): McpTrafficEntry[] {
    return [...this.entries].reverse();
  }

  /** Get entries for a specific server. */
  getForServer(serverName: string): McpTrafficEntry[] {
    return this.entries.filter(e => e.server === serverName).reverse();
  }

  /** Get last N entries. */
  getLast(n: number): McpTrafficEntry[] {
    return this.entries.slice(-n).reverse();
  }

  /** Clear all entries. */
  clear(): void {
    this.entries = [];
  }

  /** Subscribe to new/updated entries. */
  onChange(listener: (entry: McpTrafficEntry) => void): { dispose: () => void } {
    this.listeners.push(listener);
    return {
      dispose: () => {
        const idx = this.listeners.indexOf(listener);
        if (idx >= 0) this.listeners.splice(idx, 1);
      },
    };
  }

  /** Compute per-server stats. */
  getServerStats(): ServerStats[] {
    const byServer = groupClientEntries(this.entries);
    return [...byServer.entries()].map(([name, entries]) => computeStatsForServer(name, entries)).sort((a, b) => b.totalCalls - a.totalCalls);
  }

  /** Generate unique entry id. */
  static generateId(): string {
    return `mcp-${Date.now()}-${Math.random().toString(RADIX_BASE36).slice(2, 8)}`;
  }

  get size(): number {
    return this.entries.length;
  }
}

// Singleton for the extension session
export const globalTrafficLog = new TrafficLog(500);

function countConsecutiveErrors(entries: readonly McpTrafficEntry[]): number {
  let count = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.status === "error") count++;
    else if (entry && entry.status !== "pending") break;
  }
  return count;
}

function groupClientEntries(entries: readonly McpTrafficEntry[]): Map<string, McpTrafficEntry[]> {
  const byServer = new Map<string, McpTrafficEntry[]>();
  for (const entry of entries) {
    if (entry.initiator === "server") continue;
    const list = byServer.get(entry.server) ?? [];
    list.push(entry);
    byServer.set(entry.server, list);
  }
  return byServer;
}

function computeBaselineLatency(successes: readonly McpTrafficEntry[]): number | undefined {
  const firstTen = successes.slice(0, 10);
  if (firstTen.length < 3) return undefined;
  return firstTen.map((e) => e.latencyMs ?? 0).reduce((a, b) => a + b, 0) / firstTen.length;
}

function computeStatsForServer(name: string, entries: readonly McpTrafficEntry[]): ServerStats {
  const completed = entries.filter((e) => e.status !== "pending");
  const successes = completed.filter((e) => e.status === "success");
  const errors = completed.filter((e) => e.status === "error");
  const latencies = completed.map((e) => e.latencyMs).filter((l): l is number => l !== undefined).sort((a, b) => a - b);
  const avgLatencyMs = latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
  const p95LatencyMs = latencies.length > 0 ? (latencies[Math.floor(latencies.length * 0.95)] ?? 0) : 0;
  const baselineLatencyMs = computeBaselineLatency(successes);
  const lastError = errors[errors.length - 1];
  const lastCall = entries[entries.length - 1];
  return {
    name,
    totalCalls: completed.length,
    successCount: successes.length,
    errorCount: errors.length,
    successRate: completed.length > 0 ? successes.length / completed.length : 1,
    avgLatencyMs,
    p95LatencyMs,
    consecutiveErrors: countConsecutiveErrors(entries),
    ...(lastError?.error?.message !== undefined ? { lastErrorMessage: lastError.error.message } : {}),
    ...(lastCall?.timestamp !== undefined ? { lastCallTime: lastCall.timestamp } : {}),
    ...(baselineLatencyMs !== undefined ? { baselineLatencyMs } : {}),
  };
}
