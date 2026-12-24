import * as net from "net";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchProxyMessage, startIpcServer } from "./ipcServer";
import { globalTrafficLog } from "./trafficLog";
import type { ProxyMessage } from "./proxyMessages";

describe("dispatchProxyMessage", () => {
  beforeEach(() => {
    globalTrafficLog.clear();
  });

  it("logs request and completes it on response", () => {
    const callbacks = { onProxyStarted: vi.fn(), onServerError: vi.fn(), onStatsChange: vi.fn() };
    dispatchProxyMessage(
      {
        type: "request",
        entryId: "e-1",
        timestamp: 1000,
        server: "files",
        method: "tools/call",
        initiator: "client",
        params: { name: "read" },
        requestRaw: '{"jsonrpc":"2.0"}',
      },
      callbacks
    );
    expect(globalTrafficLog.getAll()).toHaveLength(1);
    expect(globalTrafficLog.getAll()[0]?.status).toBe("pending");

    dispatchProxyMessage(
      {
        type: "response",
        entryId: "e-1",
        server: "files",
        initiator: "client",
        status: "success",
        latencyMs: 12,
        result: { ok: true },
        responseRaw: '{"result":{"ok":true}}',
      },
      callbacks
    );
    const updated = globalTrafficLog.getAll()[0];
    expect(updated?.status).toBe("success");
    expect(updated?.latencyMs).toBe(12);
    expect(callbacks.onStatsChange).toHaveBeenCalledTimes(2);
  });

  it("logs error responses, notifications, proxy-started, and server-error", () => {
    const callbacks = { onProxyStarted: vi.fn(), onServerError: vi.fn(), onStatsChange: vi.fn() };
    dispatchProxyMessage(
      {
        type: "request",
        entryId: "e-2",
        timestamp: 1001,
        server: "files",
        method: "tools/call",
        initiator: "client",
        params: {},
        requestRaw: "{}",
      },
      callbacks
    );
    dispatchProxyMessage(
      {
        type: "response",
        entryId: "e-2",
        server: "files",
        initiator: "client",
        status: "error",
        latencyMs: 5,
        result: undefined,
        error: { code: -32000, message: "boom" },
        responseRaw: "{}",
      },
      callbacks
    );
    expect(globalTrafficLog.getAll()[0]?.error).toEqual({ code: -32000, message: "boom" });

    dispatchProxyMessage(
      {
        type: "notification",
        timestamp: 1002,
        server: "files",
        method: "notifications/initialized",
        initiator: "client",
        params: {},
        requestRaw: "{}",
      },
      callbacks
    );
    expect(globalTrafficLog.getAll()).toHaveLength(2);
    expect(globalTrafficLog.getAll().find((e) => e.method === "notifications/initialized")?.responseRaw).toContain("notification");

    dispatchProxyMessage({ type: "proxy-started", server: "files", childPid: 99999 }, callbacks);
    expect(callbacks.onProxyStarted).toHaveBeenCalledWith("files");

    dispatchProxyMessage({ type: "server-error", server: "files", error: "ENOENT" }, callbacks);
    expect(callbacks.onServerError).toHaveBeenCalledWith("files", "ENOENT");
  });
});

describe("startIpcServer", () => {
  it("receives NDJSON proxy messages over a local socket and ignores malformed lines", async () => {
    const received: ProxyMessage[] = [];
    const handle = startIpcServer((msg) => received.push(msg));
    try {
      await new Promise<void>((resolve, reject) => {
        const client = net.createConnection(handle.socketPath(), () => {
          client.write("not-json\n");
          client.write(JSON.stringify({ type: "proxy-started", server: "demo" }) + "\n");
          client.end();
        });
        client.on("close", () => resolve());
        client.on("error", reject);
      });
      for (let i = 0; i < 20 && received.length === 0; i += 1) await new Promise<void>((r) => setImmediate(r));
      expect(received).toEqual([{ type: "proxy-started", server: "demo" }]);
    } finally {
      handle.dispose();
    }
  });
});
