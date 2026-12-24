/**
 * @file lineReader.ts
 * @description Splits a byte stream into newline-terminated UTF-8 lines.
 */

/** Longest line kept; longer lines are dropped. Above the proxy's 32 MB message cap plus JSON overhead. */
export const MAX_LINE_BYTES = 96 * 1024 * 1024;

interface ReaderState {
  pieces: Buffer[];
  length: number;
  skipping: boolean;
  readonly maxLineBytes: number;
  readonly onLine: (line: string) => void;
}

function flushLine(state: ReaderState, tail: Buffer): void {
  if (!state.skipping && state.length + tail.length <= state.maxLineBytes) {
    const line = Buffer.concat([...state.pieces, tail]).toString("utf8").trim();
    if (line) state.onLine(line);
  }
  state.pieces = [];
  state.length = 0;
  state.skipping = false;
}

function stashRemainder(state: ReaderState, rest: Buffer): void {
  if (rest.length === 0 || state.skipping) return;
  if (state.length + rest.length > state.maxLineBytes) {
    state.pieces = [];
    state.length = 0;
    state.skipping = true;
    return;
  }
  state.pieces.push(Buffer.from(rest));
  state.length += rest.length;
}

/**
 * @param onLine called with each complete line, newline removed; blank lines are skipped
 * @returns a function to feed with each received chunk
 */
export function createLineReader(onLine: (line: string) => void, maxLineBytes = MAX_LINE_BYTES): (chunk: Buffer) => void {
  const state: ReaderState = { pieces: [], length: 0, skipping: false, maxLineBytes, onLine };
  return (chunk: Buffer) => {
    let start = 0;
    for (let nl = chunk.indexOf(10, start); nl !== -1; nl = chunk.indexOf(10, start)) {
      flushLine(state, chunk.subarray(start, nl));
      start = nl + 1;
    }
    stashRemainder(state, chunk.subarray(start));
  };
}
