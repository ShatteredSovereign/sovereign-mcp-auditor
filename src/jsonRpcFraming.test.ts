import { createRequire } from "module";
import { describe, expect, it } from "vitest";

const { JsonRpcObserver } = createRequire(__filename)("./jsonRpcFraming.js") as {
  JsonRpcObserver: new (cb: (m: unknown, raw: string) => void, o?: { maxMessageBytes?: number }) => { feed: (c: unknown) => void };
};

function collect(options?: { maxMessageBytes?: number }) {
  const seen: unknown[] = [];
  const o = new JsonRpcObserver((m) => seen.push(m), options);
  return { seen, feed: (b: Buffer | string) => o.feed(typeof b === "string" ? Buffer.from(b) : b) };
}

/** Feed `bytes` in pieces of `size`. */
function inPieces(feed: (b: Buffer) => void, bytes: Buffer, size: number): void {
  for (let i = 0; i < bytes.length; i += size) feed(bytes.subarray(i, i + size));
}

describe("JsonRpcObserver", () => {
  it("reads newline-delimited messages split anywhere, including inside a multi-byte character", () => {
    const { seen, feed } = collect();
    const text = `${JSON.stringify({ id: 1, result: "héllo 测试 🚀" })}\n${JSON.stringify({ method: "x" })}\n`;
    inPieces(feed, Buffer.from(text), 1);
    expect(seen).toEqual([{ id: 1, result: "héllo 测试 🚀" }, { method: "x" }]);
  });

  it("reads Content-Length framing split anywhere", () => {
    const { seen, feed } = collect();
    const bodies = [JSON.stringify({ id: 7, result: { w: "héllo" } }), JSON.stringify({ id: 8, result: {} })];
    const stream = Buffer.from(bodies.map((b) => `Content-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}`).join(""));
    inPieces(feed, stream, 3);
    expect(seen).toEqual([{ id: 7, result: { w: "héllo" } }, { id: 8, result: {} }]);
  });

  it("skips text that is not JSON, partial JSON and blank lines", () => {
    const { seen, feed } = collect();
    feed('server ready\n{"id":1,\n\n   \n{"id":2,"result":{}}\r\n[1,2]\n{"broken": tru\n');
    expect(seen).toEqual([{ id: 2, result: {} }, [1, 2]]);
  });

  it("drops an oversized line and resynchronises at the next one", () => {
    const { seen, feed } = collect({ maxMessageBytes: 100 });
    inPieces(feed, Buffer.from(`{"big":"${"x".repeat(1000)}"}\n{"id":1}\n`), 7);
    expect(seen).toEqual([{ id: 1 }]);
  });

  it("skips an oversized framed body without buffering it", () => {
    const { seen, feed } = collect({ maxMessageBytes: 100 });
    const big = JSON.stringify({ big: "x".repeat(1000) });
    const small = JSON.stringify({ id: 2 });
    inPieces(feed, Buffer.from(`Content-Length: ${big.length}\r\n\r\n${big}Content-Length: ${small.length}\r\n\r\n${small}`), 64);
    expect(seen).toEqual([{ id: 2 }]);
  });

  it("does not log a message nested deeper than 1000, a __proto__ payload, or ill-formed UTF-8", () => {
    const proto = Object.prototype as { polluted?: unknown };
    const before = proto.polluted;
    const { seen, feed } = collect();
    feed(`${'{"a":'.repeat(1001)}1${"}".repeat(1001)}\n`);
    feed('{"__proto__":{"polluted":true},"id":1}\n');
    feed(Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]));
    feed('{"id":2}\n');
    expect(seen).toEqual([JSON.parse('{"__proto__":{"polluted":true},"id":1}'), { id: 2 }]);
    expect(proto.polluted).toBe(before);
    expect(Object.getPrototypeOf(seen[0])).toBe(Object.prototype);
  });

  it("ignores empty or non-buffer input", () => {
    const { seen, feed } = collect();
    const o = new JsonRpcObserver(() => undefined);
    expect(() => o.feed(undefined)).not.toThrow();
    expect(() => o.feed("text")).not.toThrow();
    feed(Buffer.alloc(0));
    expect(seen).toEqual([]);
  });

  it("is linear in input size for one huge message in small chunks", () => {
    const { seen, feed } = collect();
    const payload = Buffer.from(`${JSON.stringify({ id: 1, result: "y".repeat(20 * 1024 * 1024) })}\n`);
    const started = performance.now();
    inPieces(feed, payload, 64 * 1024);
    const elapsed = performance.now() - started;
    expect(seen).toHaveLength(1);
    expect(elapsed).toBeLessThan(5000); // was quadratic (hundreds of full copies) before
  }, 20_000);
});
