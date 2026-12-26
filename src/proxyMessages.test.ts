import { describe, expect, it } from "vitest";
import { parseProxyMessage } from "./proxyMessages";

const line = (value: unknown): string => JSON.stringify(value);

describe("parseProxyMessage", () => {
  it("rejects text that is not a JSON object", () => {
    for (const bad of ["", "nope", "null", "42", '"str"', "[]", "[1]"]) {
      expect(parseProxyMessage(bad)).toBeNull();
    }
  });

  it("rejects unknown types", () => {
    expect(parseProxyMessage(line({ type: "heartbeat" }))).toBeNull();
    expect(parseProxyMessage(line({ type: 7 }))).toBeNull();
    expect(parseProxyMessage(line({}))).toBeNull();
  });

  it("rejects Object.prototype property names as message types", () => {
    expect(parseProxyMessage(line({ type: "toString" }))).toBeNull();
    expect(parseProxyMessage(line({ type: "constructor" }))).toBeNull();
    expect(parseProxyMessage(line({ type: "__proto__" }))).toBeNull();
  });

  it("parses a request and defaults a missing server name", () => {
    const msg = parseProxyMessage(line({ type: "request", entryId: "e1", timestamp: 5, method: "tools/call", params: { a: 1 }, requestRaw: "{}" }));
    expect(msg).toEqual({ type: "request", initiator: "client", server: "unknown", entryId: "e1", timestamp: 5, method: "tools/call", params: { a: 1 }, requestRaw: "{}" });
  });

  it("rejects a request with a missing or mistyped required field", () => {
    expect(parseProxyMessage(line({ type: "request", timestamp: 5, method: "m" }))).toBeNull();
    expect(parseProxyMessage(line({ type: "request", entryId: "e", timestamp: "5", method: "m" }))).toBeNull();
    expect(parseProxyMessage(line({ type: "request", entryId: "e", timestamp: 5, method: 9 }))).toBeNull();
  });

  it("parses notifications", () => {
    const msg = parseProxyMessage(line({ type: "notification", server: "s", timestamp: 1, method: "notifications/x" }));
    expect(msg).toMatchObject({ type: "notification", server: "s", method: "notifications/x", requestRaw: "" });
    expect(parseProxyMessage(line({ type: "notification", server: "s", method: "m" }))).toBeNull();
  });

  it("parses responses and coerces the error shape", () => {
    const msg = parseProxyMessage(line({ type: "response", server: "s", entryId: "e", status: "error", latencyMs: 12, error: { code: -32000, message: "boom", extra: 1 } }));
    expect(msg).toMatchObject({ type: "response", status: "error", latencyMs: 12, error: { code: -32000, message: "boom" } });
    expect(parseProxyMessage(line({ type: "response", entryId: "e", status: "maybe", latencyMs: 1 }))).toBeNull();
    expect(parseProxyMessage(line({ type: "response", entryId: "e", status: "success", latencyMs: "fast" }))).toBeNull();
    expect(parseProxyMessage(line({ type: "response", status: "success", latencyMs: 1 }))).toBeNull();
  });

  it("accepts a proxy-started message with a valid child pid", () => {
    expect(parseProxyMessage(line({ type: "proxy-started", server: "s", childPid: 4242 }))).toEqual({ type: "proxy-started", server: "s", childPid: 4242 });
  });

  it("drops an invalid child pid but keeps the message", () => {
    for (const childPid of [0, -1, 1.5, "12", null, Number.NaN]) {
      expect(parseProxyMessage(line({ type: "proxy-started", server: "s", childPid }))).toEqual({ type: "proxy-started", server: "s", childPid: undefined });
    }
    expect(parseProxyMessage(line({ type: "proxy-started", server: "s" }))).toEqual({ type: "proxy-started", server: "s", childPid: undefined });
  });

  it("parses server-error with a fallback text", () => {
    expect(parseProxyMessage(line({ type: "server-error", server: "s", error: "ENOENT" }))).toEqual({ type: "server-error", server: "s", error: "ENOENT" });
    expect(parseProxyMessage(line({ type: "server-error", server: "s" }))).toEqual({ type: "server-error", server: "s", error: "unknown error" });
  });

  it("rejects a message nested deeper than 1000 and does not pollute Object.prototype", () => {
    const deep = `{"type":"request","entryId":"e","timestamp":1,"method":"m","params":${'{"a":'.repeat(1001)}1${"}".repeat(1001)}}`;
    expect(parseProxyMessage(deep)).toBeNull();
    const proto = parseProxyMessage('{"type":"request","entryId":"e","timestamp":1,"method":"m","__proto__":{"polluted":true}}');
    expect(proto).toMatchObject({ type: "request", method: "m" });
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it("reads the initiator, treating a missing or unknown value as the client (proxies before 0.2)", () => {
    const fromServer = parseProxyMessage(line({ type: "request", initiator: "server", entryId: "e", timestamp: 1, method: "sampling/createMessage" }));
    expect(fromServer).toMatchObject({ initiator: "server" });
    const old = parseProxyMessage(line({ type: "response", entryId: "e", status: "success", latencyMs: 1 }));
    expect(old).toMatchObject({ initiator: "client" });
    const odd = parseProxyMessage(line({ type: "notification", initiator: "both", timestamp: 1, method: "m" }));
    expect(odd).toMatchObject({ initiator: "client" });
  });
});
