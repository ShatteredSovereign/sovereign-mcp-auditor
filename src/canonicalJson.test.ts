import { describe, expect, it } from "vitest";
import { canonicalJson } from "./canonicalJson";

describe("canonicalJson", () => {
  it("ignores key order at every level but keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe(canonicalJson({ a: { c: null, d: [2, 1] }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
  });

  it("drops undefined members", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it("keeps a member named __proto__ as data", () => {
    const parsed = JSON.parse('{"__proto__": {"x": 1}, "a": 2}') as unknown;
    expect(canonicalJson(parsed)).toContain("__proto__");
    expect(canonicalJson(parsed)).not.toBe(canonicalJson({ a: 2 }));
  });

  it("survives hostile nesting depth and still reflects a deep change", () => {
    const deep = (leaf: string) => {
      let v: unknown = leaf;
      for (let i = 0; i < 5000; i++) v = { n: v };
      return v;
    };
    expect(() => canonicalJson(deep("a"))).not.toThrow();
    expect(canonicalJson(deep("a"))).not.toBe(canonicalJson(deep("b")));
  });

  it("matches JSON.stringify formatting for ordinary values", () => {
    const value = { a: [1, "x", true, null, { b: 2 }], c: {}, d: [] };
    expect(canonicalJson(value)).toBe(JSON.stringify(value));
    expect(canonicalJson(value, 2)).toBe(JSON.stringify(value, null, 2));
  });

  it("never throws", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(canonicalJson(cyclic)).toBe('{"self":"<cycle>"}');
    expect(canonicalJson(undefined)).toBe("null");
  });
});
