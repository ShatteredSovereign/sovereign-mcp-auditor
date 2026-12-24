/**
 * @file canonicalJson.ts
 * @description A stable text form of JSON values, for hashing and diffing.
 */

type Frame =
  | { readonly kind: "value"; readonly value: unknown; readonly depth: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "leave"; readonly node: object };

function collectMembers(node: object): Array<[string | null, unknown]> {
  if (Array.isArray(node)) return node.map((item) => [null, item]);
  const rec = node as Record<string, unknown>;
  return Object.keys(rec)
    .sort()
    .map((key): [string, unknown] => [key, rec[key]])
    .filter(([, member]) => member !== undefined);
}

function buildContainerFrames(node: object, depth: number, indent: number): Frame[] {
  const members = collectMembers(node);
  const [open, close] = Array.isArray(node) ? ["[", "]"] : ["{", "}"];
  if (members.length === 0) return [{ kind: "text", text: open + close }];
  const newline = (d: number) => (indent > 0 ? `\n${" ".repeat(indent * d)}` : "");
  const colon = indent > 0 ? ": " : ":";
  const frames: Frame[] = [{ kind: "text", text: open }];
  members.forEach(([key, member], i) => {
    const prefix = (i > 0 ? "," : "") + newline(depth + 1) + (key === null ? "" : JSON.stringify(key) + colon);
    frames.push({ kind: "text", text: prefix }, { kind: "value", value: member, depth: depth + 1 });
  });
  frames.push({ kind: "text", text: newline(depth) + close }, { kind: "leave", node });
  return frames;
}

function pushReversed(stack: Frame[], frames: readonly Frame[]): void {
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    if (f !== undefined) stack.push(f);
  }
}

interface WalkState { readonly indent: number; readonly ancestors: Set<object>; readonly stack: Frame[]; readonly out: string[]; }

function expandValue(state: WalkState, value: unknown, depth: number): void {
  const { indent, ancestors, stack, out } = state;
  if (value === null || typeof value !== "object") {
    out.push(primitive(value));
    return;
  }
  if (ancestors.has(value)) {
    out.push('"<cycle>"');
    return;
  }
  const frames = buildContainerFrames(value, depth, indent);
  if (frames.length === 1 && frames[0]?.kind === "text") {
    out.push(frames[0].text);
    return;
  }
  ancestors.add(value);
  pushReversed(stack, frames);
}

/** Canonical JSON text; `indent` spaces per level as in `JSON.stringify` (0 for compact). */
export function canonicalJson(value: unknown, indent = 0): string {
  const out: string[] = [];
  const ancestors = new Set<object>();
  const stack: Frame[] = [{ kind: "value", value, depth: 0 }];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.kind === "text") out.push(frame.text);
    else if (frame.kind === "leave") ancestors.delete(frame.node);
    else expandValue({ indent, ancestors, stack, out }, frame.value, frame.depth);
  }
  return out.join("");
}

function primitive(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  return JSON.stringify(value) ?? "null";
}
