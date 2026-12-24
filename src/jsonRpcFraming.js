/**
 * jsonRpcFraming.js — Sovereign MCP Auditor
 *
 * Splits a copy of one direction of a stdio stream into JSON messages for
 * logging. The proxy forwards every chunk before handing it here, so nothing
 * in this file can change, delay or drop the bytes the other side receives.
 *
 * MCP over stdio is newline-delimited JSON. LSP-style `Content-Length`
 * framing is also recognised, decided once from the first bytes of the stream.
 *
 * Contract:
 * - `feed(chunk)` never throws for any input and keeps at most
 *   MAX_MESSAGE_BYTES of one unfinished message. A longer message is skipped
 *   (it was forwarded; it is only not logged) and the stream resynchronises at
 *   the next newline or the next framed message.
 * - Work is linear in the bytes fed: chunks are joined once per message, not
 *   once per chunk, so a 30 MB message arriving in 64 KB pieces is not copied
 *   hundreds of times.
 * - Bytes are decoded only once a whole message is present, so a multi-byte
 *   character split across chunks is never decoded in halves.
 * - Text that is not JSON (some servers print banners) is ignored.
 */

"use strict";

/** Longest single message kept for logging. */
const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const HEADER_PREFIX = Buffer.from("Content-Length:", "latin1");
const NEWLINE = 0x0a;
const HEADER_END = Buffer.from("\r\n\r\n", "latin1");
/** A header block longer than this is not a header; resynchronise. */
const MAX_HEADER_BYTES = 8 * 1024;

class JsonRpcObserver {
  /**
   * @param {(message: object, raw: string) => void} onMessage called once per
   *   JSON object or array seen. Exceptions it throws are not caught here.
   * @param {{ maxMessageBytes?: number }} [options] for tests
   */
  constructor(onMessage, options = {}) {
    this.onMessage = onMessage;
    this.maxMessageBytes = options.maxMessageBytes ?? MAX_MESSAGE_BYTES;
    /** "line" or "header"; null until the first bytes decide. */
    this.mode = null;
    /** Pieces of the unfinished message and their total length. */
    this.pieces = [];
    this.length = 0;
    /** Line mode: an oversized line is being skipped up to its newline. */
    this.skippingLine = false;
    /** Header mode: body length of the current message, once its header is read. */
    this.bodyLength = -1;
    /** Header mode: bytes of an oversized body still to skip. */
    this.skipBytes = 0;
  }

  /** @param {Buffer} chunk bytes that were just forwarded */
  feed(chunk) {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) return;
    if (this.mode === null) {
      this.detectAndDispatch(chunk);
      return;
    }
    this.dispatch(chunk);
  }

  detectAndDispatch(chunk) {
    this.keep(chunk);
    const head = this.peek(HEADER_PREFIX.length);
    if (head.length < HEADER_PREFIX.length && HEADER_PREFIX.subarray(0, head.length).equals(head)) return;
    this.mode = head.equals(HEADER_PREFIX) ? "header" : "line";
    this.dispatch(this.take());
  }

  dispatch(chunk) {
    if (this.mode === "header") this.feedHeader(chunk);
    else this.feedLines(chunk);
  }

  // ── Newline-delimited ─────────────────────────────────────────────────────

  emitLinePart(part) {
    if (this.skippingLine) {
      this.skippingLine = false;
    } else if (this.length + part.length <= this.maxMessageBytes) {
      this.keep(part);
      this.emit(this.take());
    }
    this.drop();
  }

  feedLines(chunk) {
    let start = 0;
    for (let nl = chunk.indexOf(NEWLINE, start); nl !== -1; nl = chunk.indexOf(NEWLINE, start)) {
      this.emitLinePart(chunk.subarray(start, nl));
      start = nl + 1;
    }
    this.stashLineRemainder(chunk.subarray(start));
  }

  stashLineRemainder(rest) {
    if (rest.length === 0 || this.skippingLine) return;
    if (this.length + rest.length > this.maxMessageBytes) {
      this.drop();
      this.skippingLine = true;
      return;
    }
    this.keep(Buffer.from(rest));
  }

  // ── Content-Length framed ─────────────────────────────────────────────────

  feedHeader(chunk) {
    let rest = chunk;
    while (rest.length > 0) {
      rest = this.stepHeader(rest);
    }
  }

  stepHeader(chunk) {
    if (this.skipBytes > 0) {
      const skipped = Math.min(this.skipBytes, chunk.length);
      this.skipBytes -= skipped;
      return chunk.subarray(skipped);
    }
    if (this.bodyLength < 0) return this.consumeHeaderBlock(chunk);
    return this.consumeBodyBlock(chunk);
  }

  consumeHeaderBlock(chunk) {
    this.keep(chunk);
    const buffered = this.take();
    const end = buffered.indexOf(HEADER_END);
    if (end === -1) {
      if (buffered.length <= MAX_HEADER_BYTES) this.keep(buffered);
      return Buffer.alloc(0);
    }
    const match = /Content-Length:\s*(\d+)/i.exec(buffered.toString("latin1", 0, end));
    const next = buffered.subarray(end + HEADER_END.length);
    if (!match) return next;
    const length = Number(match[1]);
    if (length > this.maxMessageBytes) this.skipBytes = length;
    else this.bodyLength = length;
    return next;
  }

  consumeBodyBlock(chunk) {
    const needed = this.bodyLength - this.length;
    if (chunk.length < needed) {
      this.keep(Buffer.from(chunk));
      return Buffer.alloc(0);
    }
    this.keep(chunk.subarray(0, needed));
    this.emit(this.take());
    this.bodyLength = -1;
    return chunk.subarray(needed);
  }

  // ── Buffer of the unfinished message ──────────────────────────────────────

  keep(piece) {
    this.pieces.push(piece);
    this.length += piece.length;
  }

  /** The first `n` buffered bytes, without consuming them. */
  peek(n) {
    return this.take(false).subarray(0, n);
  }

  /** Join the buffered pieces into one buffer; unless `consume` is false, empty the buffer. */
  take(consume = true) {
    const joined = this.pieces.length === 1 ? this.pieces[0] : Buffer.concat(this.pieces, this.length);
    if (consume) this.drop();
    else this.pieces = [joined];
    return joined;
  }

  drop() {
    this.pieces = [];
    this.length = 0;
  }

  emit(bytes) {
    const text = bytes.toString("utf8").trim();
    if (text === "" || (text[0] !== "{" && text[0] !== "[")) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message !== null && typeof message === "object") this.onMessage(message, text);
  }
}

module.exports = { JsonRpcObserver, MAX_MESSAGE_BYTES };
