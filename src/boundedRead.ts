/**
 * Bounded UTF-8 file reader using openSync + fstatSync + readSync.
 *
 * Avoids TOCTOU races between stat and read and refuses files above `maxBytes`.
 *
 * @packageDocumentation
 */

import * as fs from "node:fs";

/** Error thrown when a file exceeds the configured byte cap. */
export class FileTooLargeError extends Error {
  public readonly maxBytes: number;
  public constructor(maxBytes: number) {
    super(`file exceeds ${String(maxBytes)} byte limit`);
    this.name = "FileTooLargeError";
    this.maxBytes = maxBytes;
  }
}

/** Read a regular file as UTF-8, refusing anything larger than `maxBytes`. */
function readFdExact(fd: number, size: number): Buffer {
  const buf = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const n = fs.readSync(fd, buf, offset, size - offset, offset);
    if (n === 0) break;
    offset += n;
  }
  return buf.subarray(0, offset);
}

/** Read a regular file as UTF-8, refusing anything larger than `maxBytes`. */
export function readBoundedUtf8(target: string, maxBytes: number): string {
  const fd = fs.openSync(target, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("not a regular file");
    if (stat.size > maxBytes) throw new FileTooLargeError(maxBytes);
    return readFdExact(fd, stat.size).toString("utf-8");
  } finally {
    fs.closeSync(fd);
  }
}
