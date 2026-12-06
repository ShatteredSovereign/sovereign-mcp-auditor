import { describe, expect, it } from "vitest";
import { createLineReader } from "./lineReader";

describe("createLineReader", () => {
  it("decodes a multi-byte character split across chunks", () => {
    const lines: string[] = [];
    const feed = createLineReader((l) => lines.push(l));
    const bytes = Buffer.from("héllo 测试 🚀\nsecond\n");
    for (let i = 0; i < bytes.length; i++) feed(bytes.subarray(i, i + 1));
    expect(lines).toEqual(["héllo 测试 🚀", "second"]);
  });

  it("skips blank lines and keeps an unterminated tail for the next chunk", () => {
    const lines: string[] = [];
    const feed = createLineReader((l) => lines.push(l));
    feed(Buffer.from("a\n\n  \nb"));
    expect(lines).toEqual(["a"]);
    feed(Buffer.from("c\n"));
    expect(lines).toEqual(["a", "bc"]);
  });

  it("drops an oversized line and carries on", () => {
    const lines: string[] = [];
    const feed = createLineReader((l) => lines.push(l), 10);
    feed(Buffer.from("x".repeat(8)));
    feed(Buffer.from("x".repeat(8)));
    feed(Buffer.from("xx\nok\n"));
    expect(lines).toEqual(["ok"]);
  });
});
