/**
 * @file lineReader.ts
 * @description Splits a byte stream into newline-terminated UTF-8 lines.
 *
 * Used for the proxy→extension socket. Two properties the naive
 * `buffer += chunk.toString(); buffer.split("\n")` lacked:
 * - a multi-byte character split across two chunks is decoded whole, because
 *   bytes are decoded only once their line is complete;
 * - cost is linear in the bytes read: only the new chunk is searched for a
 *   newline, and the pieces of a long line are joined once, so a 30 MB tool
 *   result arriving in 64 KB chunks is not rescanned hundreds of times.
 *
 * A line longer than `maxLineBytes` is skipped up to its newline rather than
 * buffered without limit.
 */

/** Longest line kept; longer lines are dropped. Above the proxy's 32 MB message cap plus JSON overhead. */
export const MAX_LINE_BYTES = 96 * 1024 * 1024;

/**
 * @param onLine called with each complete line, newline removed; blank lines are skipped
 * @returns a function to feed with each received chunk
 */
export function createLineReader(onLine: (line: string) => void, maxLineBytes = MAX_LINE_BYTES): (chunk: Buffer) => void {
  let pieces: Buffer[] = [];
  let length = 0;
  let skipping = false;

  return (chunk: Buffer) => {
    let start = 0;
    for (let newline = chunk.indexOf(10, start); newline !== -1; newline = chunk.indexOf(10, start)) {
      const tail = chunk.subarray(start, newline);
      if (!skipping && length + tail.length <= maxLineBytes) {
        const line = Buffer.concat([...pieces, tail]).toString("utf8").trim();
        if (line) onLine(line);
      }
      pieces = [];
      length = 0;
      skipping = false;
      start = newline + 1;
    }
    if (start >= chunk.length || skipping) return;
    const rest = chunk.subarray(start);
    if (length + rest.length > maxLineBytes) {
      pieces = [];
      length = 0;
      skipping = true;
      return;
    }
    pieces.push(Buffer.from(rest));
    length += rest.length;
  };
}
