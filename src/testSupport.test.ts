/**
 * Tests for the shared test helpers that carry logic of their own. A helper
 * that resolves too early or never rejects would hide the very races the
 * process tests rely on it to rule out.
 */
import { PassThrough } from "stream";
import { describe, expect, it } from "vitest";
import { readUntil, timeInWorker, timeRegex, type LabelledInput } from "./testSupport";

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

describe("timeInWorker", () => {
  const inputs: LabelledInput[] = Array.from({ length: 12 }, (_, i) => [`input ${String(i)}`, `payload-${String(i)}`]);
  const busyWait = "const spin = (ms) => { const end = performance.now() + ms; while (performance.now() < end) {} };";

  it("reports a consistently slow input as slow (a real ReDoS is slow on every sample)", async () => {
    const setup = `${busyWait} return (t) => { if (t === "payload-7") spin(300); };`;
    const { worstLabel, worstMs } = await timeInWorker(setup, inputs, "slow", 20_000);
    expect(worstLabel).toBe("input 7");
    expect(worstMs).toBeGreaterThan(250);
  });

  it("does not let a one-off stall on one sample fail the budget", async () => {
    // The warm-up calls run on input 0; the stall hits only the first timed call of input 5.
    const setup = `${busyWait} let seen = 0; return (t) => { if (t === "payload-5") { seen += 1; if (seen === 1) spin(400); } };`;
    const { worstMs } = await timeInWorker(setup, inputs, "stall", 20_000);
    expect(worstMs).toBeLessThan(250);
  });

  it("still fails a catastrophic pattern at the deadline instead of hanging", async () => {
    await expect(timeRegex(/^(?:a|a)*$/, [["a x 40 then !", `${"a".repeat(40)}!`]], 1_000)).rejects.toThrow(/did not finish/);
  });
});
