import { describe, expect, it } from "vitest";
import { exceedsMaxNesting } from "./jsonNesting";

function nest(depth: number): unknown {
  let value: unknown = 1;
  for (let i = 0; i < depth; i++) value = { a: value };
  return value;
}

describe("exceedsMaxNesting", () => {
  it("counts container depth the same way the JSONC parser does", () => {
    expect(exceedsMaxNesting(1, 1000)).toBe(false);
    expect(exceedsMaxNesting({}, 1000)).toBe(false);
    expect(exceedsMaxNesting(nest(1000), 1000)).toBe(false);
    expect(exceedsMaxNesting(nest(1001), 1000)).toBe(true);
  });

  it("does not treat __proto__, constructor or prototype keys as prototype writes", () => {
    const value = JSON.parse('{"__proto__":{"a":{"b":1}},"constructor":{"prototype":{"c":1}}}') as unknown;
    expect(exceedsMaxNesting(value, 1000)).toBe(false);
    expect((Object.prototype as { a?: unknown }).a).toBeUndefined();
  });
});
