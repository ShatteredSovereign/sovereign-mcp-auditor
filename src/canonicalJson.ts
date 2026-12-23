/**
 * @file canonicalJson.ts
 * @description A stable text form of JSON values, for hashing and diffing.
 *
 * Object keys are sorted at every level and `undefined` members dropped, so
 * two definitions that differ only in key order (which servers do not keep
 * stable) produce the same text. Array order is kept: it can carry meaning
 * (enum order, `required`).
 *
 * The walk is iterative, not recursive: a hostile server can send a schema
 * nested tens of thousands of levels deep, which would overflow the stack of
 * a recursive serializer (`JSON.stringify` included) and make every deep
 * definition hash the same. Members named `__proto__` are ordinary keys. A
 * cycle (impossible in parsed JSON, possible in a caller's object) is written
 * as `"<cycle>"`. Never throws.
 */

type Frame =
  | { readonly kind: "value"; readonly value: unknown; readonly depth: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "leave"; readonly node: object };

/** Canonical JSON text; `indent` spaces per level as in `JSON.stringify` (0 for compact). */
export function canonicalJson(value: unknown, indent = 0): string {
  const out: string[] = [];
  const ancestors = new Set<object>();
  const stack: Frame[] = [{ kind: "value", value, depth: 0 }];
  const newline = (depth: number) => (indent > 0 ? `\n${" ".repeat(indent * depth)}` : "");
  const colon = indent > 0 ? ": " : ":";

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "text") {
      out.push(frame.text);
      continue;
    }
    if (frame.kind === "leave") {
      ancestors.delete(frame.node);
      continue;
    }
    const { value: v, depth } = frame;
    if (v === null || typeof v !== "object") {
      out.push(primitive(v));
      continue;
    }
    if (ancestors.has(v)) {
      out.push('"<cycle>"');
      continue;
    }
    const members: Array<[string | null, unknown]> = Array.isArray(v)
      ? v.map((item) => [null, item])
      : Object.keys(v)
          .sort()
          .map((key) => [key, (v as Record<string, unknown>)[key]] as [string, unknown])
          .filter(([, member]) => member !== undefined);
    const [open, close] = Array.isArray(v) ? ["[", "]"] : ["{", "}"];
    if (members.length === 0) {
      out.push(open + close);
      continue;
    }
    ancestors.add(v);
    // Pushed in reverse so they pop in order.
    const frames: Frame[] = [{ kind: "text", text: open }];
    members.forEach(([key, member], i) => {
      const prefix = (i > 0 ? "," : "") + newline(depth + 1) + (key === null ? "" : JSON.stringify(key) + colon);
      frames.push({ kind: "text", text: prefix }, { kind: "value", value: member, depth: depth + 1 });
    });
    frames.push({ kind: "text", text: newline(depth) + close }, { kind: "leave", node: v });
    for (let i = frames.length - 1; i >= 0; i--) { const f = frames[i]; if (f !== undefined) stack.push(f); }
  }
  return out.join("");
}

/** A primitive as JSON writes it; values JSON cannot represent become `null`, as in arrays. */
function primitive(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  return JSON.stringify(value) ?? "null";
}
