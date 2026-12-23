import { describe, expect, it } from "vitest";
import { TrafficLog, type McpTrafficEntry } from "./trafficLog";

const entry = (id: string, patch: Partial<McpTrafficEntry>): McpTrafficEntry => ({
  id, timestamp: 1, server: "s", method: "tools/call", status: "success", latencyMs: 10, requestRaw: "", ...patch,
});

describe("TrafficLog.getServerStats", () => {
  it("leaves exchanges the server started out of the server's health", () => {
    const log = new TrafficLog();
    log.add(entry("a", {}));
    log.add(entry("b", { initiator: "client", latencyMs: 30 }));
    log.add(entry("c", { initiator: "server", method: "sampling/createMessage", latencyMs: 9000, status: "error" }));
    log.add(entry("d", { initiator: "server", method: "notifications/tools/list_changed", latencyMs: 0 }));
    const [stats] = log.getServerStats();
    expect(stats?.totalCalls).toBe(2);
    expect(stats?.errorCount).toBe(0);
    expect(stats?.avgLatencyMs).toBe(20);
  });
});
