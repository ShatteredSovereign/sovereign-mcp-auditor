/**
 * Tests for the shared test helpers that carry logic of their own. A helper
 * that resolves too early or never rejects would hide the very races the
 * process tests rely on it to rule out.
 */
import { PassThrough } from "stream";
import { describe, expect, it } from "vitest";
import { readUntil } from "./testSupport";

describe("readUntil", () => {
  it("waits across chunks until the condition holds, then resolves with everything read", async () => {
    const stream = new PassThrough();
    const calls: string[] = [];
    const read = readUntil(stream, (text) => {
      calls.push(text);
      return text.endsWith("\n");
    });
    stream.write("first ");
    stream.write("half\n");

    await expect(read).resolves.toBe("first half\n");
    expect(calls).toEqual(["first ", "first half\n"]);
  });

  it("decodes a multi-byte character split between two chunks", async () => {
    const stream = new PassThrough();
    const bytes = Buffer.from("é✓\n", "utf8");
    const read = readUntil(stream, (text) => text.endsWith("\n"));
    stream.write(bytes.subarray(0, 1));
    stream.write(bytes.subarray(1, 4));
    stream.write(bytes.subarray(4));

    await expect(read).resolves.toBe("é✓\n");
  });

  it("reads a stream that was paused before it was called", async () => {
    const stream = new PassThrough();
    stream.pause();
    stream.write("queued\n");
    const read = readUntil(stream, (text) => text.endsWith("\n"));

    await expect(read).resolves.toBe("queued\n");
  });

  it("rejects, saying how much arrived, if the stream ends first", async () => {
    const stream = new PassThrough();
    const read = readUntil(stream, (text) => text.length >= 10);
    stream.end("short");

    await expect(read).rejects.toThrow("stream ended after 5 characters, before the expected output");
  });

  it("rejects if the stream is destroyed first", async () => {
    const stream = new PassThrough();
    const read = readUntil(stream, () => false);
    stream.destroy();

    await expect(read).rejects.toThrow("stream ended after 0 characters");
  });

  it("rejects with the stream's own error", async () => {
    const stream = new PassThrough();
    const read = readUntil(stream, () => false);
    stream.destroy(new Error("pipe broke"));

    await expect(read).rejects.toThrow("pipe broke");
  });

  it("removes its listeners once settled", async () => {
    const stream = new PassThrough();
    const read = readUntil(stream, () => true);
    stream.write("x");
    await read;

    expect([stream.listenerCount("data"), stream.listenerCount("end"), stream.listenerCount("close"), stream.listenerCount("error")]).toEqual([0, 0, 0, 0]);
  });
});
