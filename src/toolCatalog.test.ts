import { describe, expect, it } from "vitest";
import { ToolCatalog } from "./toolCatalog";
import type { McpTrafficEntry } from "./trafficLog";

let n = 0;
function listCall(server: string, result: unknown, params?: unknown, patch: Partial<McpTrafficEntry> = {}): McpTrafficEntry {
  return { id: `e${++n}`, timestamp: 1, server, method: "tools/list", params, result, status: "success", requestRaw: "", ...patch };
}

describe("ToolCatalog", () => {
  it("reports a single-page listing once, even when the log reports the entry twice", () => {
    const catalog = new ToolCatalog();
    const entry = listCall("s", { tools: [{ name: "a" }] });
    expect(catalog.observe(entry)).toEqual({ server: "s", tools: [{ name: "a" }] });
    expect(catalog.observe(entry)).toBeUndefined();
  });

  it("joins pages and reports when the last page arrives", () => {
    const catalog = new ToolCatalog();
    expect(catalog.observe(listCall("s", { tools: [{ name: "a" }], nextCursor: "p2" }))).toBeUndefined();
    expect(catalog.observe(listCall("s", { tools: [{ name: "b" }] }, { cursor: "p2" }))?.tools.map((t) => t.name)).toEqual(["a", "b"]);
  });

  it("ignores a later page whose first page was not seen, and restarts on a new first page", () => {
    const catalog = new ToolCatalog();
    expect(catalog.observe(listCall("s", { tools: [{ name: "b" }] }, { cursor: "p2" }))).toBeUndefined();
    catalog.observe(listCall("s", { tools: [{ name: "a" }], nextCursor: "p2" }));
    expect(catalog.observe(listCall("s", { tools: [{ name: "x" }] }))?.tools.map((t) => t.name)).toEqual(["x"]);
  });

  it("ignores pending, failed, other-method and server-initiated entries, and malformed tools", () => {
    const catalog = new ToolCatalog();
    expect(catalog.observe(listCall("s", undefined, undefined, { status: "pending" }))).toBeUndefined();
    expect(catalog.observe(listCall("s", undefined, undefined, { status: "error" }))).toBeUndefined();
    expect(catalog.observe(listCall("s", { tools: [] }, undefined, { method: "tools/call" }))).toBeUndefined();
    expect(catalog.observe(listCall("s", { tools: [] }, undefined, { initiator: "server" }))).toBeUndefined();
    expect(catalog.observe(listCall("s", { tools: [null, 1, { name: 5 }, { name: "ok" }, []] }))?.tools).toEqual([{ name: "ok" }]);
    expect(catalog.observe(listCall("t", "not an object"))?.tools).toEqual([]);
  });

  it("drops a listing that pages past the limit", () => {
    const catalog = new ToolCatalog();
    const page = (i: number) => ({ tools: Array.from({ length: 1000 }, (_, k) => ({ name: `t${i}-${k}` })), nextCursor: `c${i + 1}` });
    catalog.observe(listCall("s", page(0)));
    for (let i = 1; i < 10; i++) expect(catalog.observe(listCall("s", page(i), { cursor: `c${i}` }))).toBeUndefined();
    expect(catalog.observe(listCall("s", { tools: [] }, { cursor: "c10" }))).toBeUndefined();
  });

  it("keeps the latest listing of each server", () => {
    const catalog = new ToolCatalog();
    catalog.observe(listCall("a", { tools: [{ name: "x" }] }));
    catalog.observe(listCall("b", { tools: [{ name: "y" }] }));
    catalog.observe(listCall("a", { tools: [{ name: "z" }] }));
    expect(catalog.listings().map((l) => [l.server, l.tools[0]?.name]).sort()).toEqual([["a", "z"], ["b", "y"]]);
  });
});
