import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeUtf8Fatal, decodeUtf8FatalPrefix, InvalidUtf8Error, readBoundedUtf8 } from "./boundedRead";
import { makeTempDir, removeDir } from "./testSupport";

let dir: string;
beforeEach(() => {
  dir = makeTempDir("bounded-read");
});
afterEach(() => removeDir(dir));

describe("readBoundedUtf8", () => {
  it("reads well-formed UTF-8, including a BOM", () => {
    const file = path.join(dir, "ok.txt");
    fs.writeFileSync(file, "\uFEFFhello 测试");
    expect(readBoundedUtf8(file, 1024)).toBe("\uFEFFhello 测试");
  });

  it("refuses ill-formed UTF-8 instead of substituting replacement characters", () => {
    const file = path.join(dir, "bad.txt");
    fs.writeFileSync(file, Buffer.from([0x68, 0xff, 0x69]));
    expect(() => readBoundedUtf8(file, 1024)).toThrow(InvalidUtf8Error);
  });
});

describe("decodeUtf8Fatal", () => {
  it("round-trips valid text and rejects a lone continuation byte", () => {
    expect(decodeUtf8Fatal(Buffer.from("ok"))).toBe("ok");
    expect(() => decodeUtf8Fatal(Buffer.from([0x80]))).toThrow(InvalidUtf8Error);
  });

  it("drops a truncated trailing sequence from a prefix, but still rejects illegal bytes", () => {
    const euro = Buffer.from("€");
    expect(decodeUtf8FatalPrefix(euro.subarray(0, 2))).toBe("");
    expect(decodeUtf8Fatal(Buffer.from("\uFEFFok"))).toBe("\uFEFFok");
    expect(() => decodeUtf8FatalPrefix(Buffer.from([0xff, 0x80]))).toThrow(InvalidUtf8Error);
  });
});
