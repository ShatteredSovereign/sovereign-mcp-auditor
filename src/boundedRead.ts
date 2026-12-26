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

/** Options for {@link readBoundedUtf8}. */
export interface BoundedReadOptions {
  /** Refuse symlinks atomically via `O_NOFOLLOW` when supported by the OS. */
  readonly noFollow?: boolean;
}

/** Error thrown when a file is not well-formed UTF-8. */
export class InvalidUtf8Error extends Error {
  public constructor() {
    super("not valid UTF-8");
    this.name = "InvalidUtf8Error";
  }
}

/** Decode `buf` as UTF-8, refusing truncated or illegal sequences. */
export function decodeUtf8Fatal(buf: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    throw new InvalidUtf8Error();
  }
}

/** Expected length of a UTF-8 sequence from its lead byte, or 0 when the lead is illegal. */
function utf8LeadLength(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead < 0xe0) return 2;
  if (lead < 0xf0) return 3;
  if (lead < 0xf8) return 4;
  return 0;
}

/** Index of the last non-continuation byte, or -1 when every byte is a continuation. */
function lastLeadIndex(buf: Buffer): number {
  let i = buf.length - 1;
  while (i >= 0 && ((buf[i] ?? 0) & 0xc0) === 0x80) i--;
  return i;
}

/** Bytes of an incomplete trailing UTF-8 sequence, or 0 when the tail is complete or illegal. */
function incompleteUtf8Tail(buf: Buffer): number {
  if (buf.length === 0) return 0;
  const i = lastLeadIndex(buf);
  if (i < 0) return buf.length;
  const need = utf8LeadLength(buf[i] ?? 0);
  if (need === 0) return 0;
  const have = buf.length - i;
  return have < need ? have : 0;
}

/**
 * Decode a possibly truncated UTF-8 prefix. A cut in the last character is
 * dropped; illegal bytes anywhere else still fail.
 */
export function decodeUtf8FatalPrefix(buf: Buffer): string {
  const drop = incompleteUtf8Tail(buf);
  return decodeUtf8Fatal(drop === 0 ? buf : buf.subarray(0, buf.length - drop));
}

/** Read a regular file as UTF-8, refusing anything larger than `maxBytes`. */
export function readBoundedUtf8(target: string, maxBytes: number, options?: BoundedReadOptions): string {
  const noFollow = options?.noFollow && typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(target, fs.constants.O_RDONLY | noFollow);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("not a regular file");
    if (stat.size > maxBytes) throw new FileTooLargeError(maxBytes);
    return decodeUtf8Fatal(readFdExact(fd, stat.size));
  } finally {
    fs.closeSync(fd);
  }
}
