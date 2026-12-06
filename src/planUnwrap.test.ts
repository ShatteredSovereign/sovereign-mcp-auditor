import { describe, expect, it } from "vitest";
import { ORIGINAL_MARKER, planUnwrap, proxyIpcPath } from "./unwrapProxy";
import { proxiedEntry } from "./testSupport";

describe("planUnwrap", () => {
  it("restores a proxied entry from its marker and keeps other fields", () => {
    const raw = { ...proxiedEntry("files", "npx", ["-y", "files"]), autoApprove: ["read"], [ORIGINAL_MARKER]: { command: "npx", args: ["-y", "files"] } };
    const plan = planUnwrap([{ name: "files", path: ["mcpServers", "files"], raw }]);

    expect(plan.unwrapped).toEqual(["files"]);
    expect(plan.edits).toEqual([{ path: ["mcpServers", "files"], value: { command: "npx", args: ["-y", "files"], autoApprove: ["read"] } }]);
  });

  it("falls back to peeling layers when the marker is missing", () => {
    const once = proxiedEntry("db", "uvx", ["db-server"]);
    const twice = proxiedEntry("db", once.command, once.args);
    const plan = planUnwrap([{ name: "db", path: ["servers", "db"], raw: twice }]);

    expect(plan.edits).toEqual([{ path: ["servers", "db"], value: { command: "uvx", args: ["db-server"] } }]);
  });

  it("leaves plain entries, and entries that are not objects, alone", () => {
    const plan = planUnwrap([
      { name: "plain", path: ["mcpServers", "plain"], raw: { command: "npx", args: ["plain"] } },
      { name: "list", path: ["mcpServers", "list"], raw: ["nope"] },
      { name: "nothing", path: ["mcpServers", "nothing"], raw: null },
    ]);

    expect(plan).toEqual({ edits: [], unwrapped: [] });
  });

  it("does not modify the entries it reads", () => {
    const raw = { ...proxiedEntry("a", "npx", ["a"]), [ORIGINAL_MARKER]: { command: "npx", args: ["a"] } };
    const snapshot = JSON.stringify(raw);
    planUnwrap([{ name: "a", path: ["a"], raw }]);
    expect(JSON.stringify(raw)).toBe(snapshot);
  });
});

describe("planUnwrap with an owner check", () => {
  it("keeps entries whose IPC path the check rejects, and reads both argument forms", () => {
    const mine = { command: "node", args: ["/ext/src/mcpProxy.js", "--server", "a", "--ipc", "/tmp/mine.sock", "--", "npx", "a"] };
    const theirs = { command: "node", args: ["/ext/src/mcpProxy.js", "--server", "b", "--target", "uvx", "--args", "[\"b\"]", "--ipc", "/tmp/theirs.sock"] };
    const plan = planUnwrap(
      [
        { name: "a", path: ["mcpServers", "a"], raw: mine },
        { name: "b", path: ["mcpServers", "b"], raw: theirs },
      ],
      (ipc) => ipc !== "/tmp/theirs.sock"
    );
    expect(plan.unwrapped).toEqual(["a"]);
    expect(proxyIpcPath(theirs)).toBe("/tmp/theirs.sock");
    expect(proxyIpcPath({ command: "npx", args: ["a"] })).toBeUndefined();
  });
});
