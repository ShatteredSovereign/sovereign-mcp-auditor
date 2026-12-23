import { createRequire } from "module";
import { describe, expect, it } from "vitest";

const { createRpcRouter, MAX_RAW_CHARS } = createRequire(__filename)("./rpcRouter.js") as {
  createRpcRouter: (o: object) => { observe: (from: string, m: unknown, raw?: string) => void; pendingCount: () => number };
  MAX_RAW_CHARS: number;
};

type Emitted = Record<string, unknown>;

function router(maxPending?: number) {
  const out: Emitted[] = [];
  let n = 0;
  let clock = 1000;
  const r = createRpcRouter({
    server: "srv",
    emit: (m: Emitted) => out.push(m),
    now: () => (clock += 5),
    newEntryId: () => `e${++n}`,
    maxPending,
  });
  const send = (from: "client" | "server", m: unknown) => r.observe(from, m, JSON.stringify(m));
  return { r, out, send };
}

describe("rpcRouter", () => {
  it("pairs a client request with the server's response", () => {
    const { out, send } = router();
    send("client", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    send("server", { jsonrpc: "2.0", id: 1, result: { tools: [] } });
    expect(out.map((m) => [m.type, m.initiator, m.method, m.status])).toEqual([
      ["request", "client", "tools/list", undefined],
      ["response", "client", "tools/list", "success"],
    ]);
    expect(out[1]?.entryId).toBe(out[0]?.entryId);
    expect(out[1]?.latencyMs).toBeGreaterThan(0);
  });

  it("does not mistake a server request that reuses a client id for the response (the 0.1.3 bug)", () => {
    const { out, send } = router();
    send("client", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    send("server", { jsonrpc: "2.0", id: 1, method: "sampling/createMessage", params: { maxTokens: 10 } });
    send("server", { jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    send("server", { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "add" }] } });
    send("client", { jsonrpc: "2.0", id: 1, result: { content: { type: "text", text: "ok" } } });

    expect(out.map((m) => [m.type, m.initiator, m.method])).toEqual([
      ["request", "client", "tools/list"],
      ["request", "server", "sampling/createMessage"],
      ["notification", "server", "notifications/tools/list_changed"],
      ["response", "client", "tools/list"],
      ["response", "server", "sampling/createMessage"],
    ]);
    expect(out[3]?.result).toEqual({ tools: [{ name: "add" }] });
    expect(out[3]?.entryId).toBe(out[0]?.entryId);
    expect(out[4]?.entryId).toBe(out[1]?.entryId);
  });

  it("keeps number and string ids apart", () => {
    const { out, send } = router();
    send("client", { id: 1, method: "a" });
    send("client", { id: "1", method: "b" });
    send("server", { id: "1", result: {} });
    send("server", { id: 1, result: {} });
    expect(out.filter((m) => m.type === "response").map((m) => m.method)).toEqual(["b", "a"]);
  });

  it("handles interleaved ids answered out of order", () => {
    const { out, send } = router();
    for (let i = 0; i < 50; i++) send("client", { id: i, method: `m${i}` });
    for (let i = 49; i >= 0; i--) send("server", { id: i, result: i });
    const responses = out.filter((m) => m.type === "response");
    expect(responses).toHaveLength(50);
    expect(responses.every((m) => m.method === `m${String(m.result)}`)).toBe(true);
  });

  it("reports errors, and ignores responses with no matching request", () => {
    const { out, send } = router();
    send("server", { id: 9, result: {} });
    send("server", { id: null, error: { code: -32700, message: "Parse error" } });
    send("client", { id: 2, method: "tools/call" });
    send("server", { id: 2, error: { code: -32000, message: "boom" } });
    expect(out.filter((m) => m.type === "response")).toEqual([
      expect.objectContaining({ status: "error", error: { code: -32000, message: "boom" } }),
    ]);
  });

  it("forgets a cancelled request so a late answer is not paired with it", () => {
    const { r, out, send } = router();
    send("client", { id: 3, method: "tools/call" });
    send("client", { method: "notifications/cancelled", params: { requestId: 3 } });
    expect(r.pendingCount()).toBe(0);
    send("server", { id: 3, result: {} });
    expect(out.some((m) => m.type === "response")).toBe(false);
  });

  it("splits JSON-RPC batches", () => {
    const { out, send } = router();
    send("client", [{ id: 1, method: "a" }, { method: "notifications/initialized" }, 7, null]);
    send("server", [{ id: 1, result: {} }]);
    expect(out.map((m) => m.type)).toEqual(["request", "notification", "response"]);
  });

  it("does not recurse into nested arrays (a deeply nested batch cannot exhaust the stack)", () => {
    const { r, out } = router();
    const deep = JSON.parse("[".repeat(100_000) + "]".repeat(100_000)) as unknown;
    expect(() => r.observe("client", deep, "")).not.toThrow();
    expect(() => r.observe("client", [[{ id: 1, method: "nested" }]], "")).not.toThrow();
    expect(out).toEqual([]);
  });

  it("bounds unanswered requests", () => {
    const { r, out, send } = router(100);
    for (let i = 0; i < 1000; i++) send("client", { id: i, method: "m" });
    expect(r.pendingCount()).toBe(100);
    send("server", { id: 0, result: {} }); // forgotten
    send("server", { id: 999, result: {} });
    expect(out.filter((m) => m.type === "response")).toHaveLength(1);
  });

  it("ignores junk and never throws", () => {
    const { r, out } = router();
    for (const junk of [null, 1, "x", true, [], {}, { id: {} , method: "m" }, { method: 5 }, { id: 1 }, { result: 1 }]) {
      expect(() => r.observe("client", junk, "")).not.toThrow();
      expect(() => r.observe("server", junk)).not.toThrow();
    }
    expect(() => r.observe("sideways", { id: 1, method: "m" }, "")).not.toThrow();
    expect(out.filter((m) => m.type === "request")).toHaveLength(0);
  });

  it("clips raw text but keeps the parsed payload whole", () => {
    const { out, send } = router();
    const big = "x".repeat(MAX_RAW_CHARS * 2);
    send("client", { id: 1, method: "tools/call", params: { big } });
    expect((out[0]?.requestRaw as string).length).toBeLessThan(MAX_RAW_CHARS + 50);
    expect((out[0]?.params as { big: string }).big).toHaveLength(big.length);
  });
});
