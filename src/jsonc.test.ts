import { describe, expect, it } from "vitest";
import { applyEdits, findNode, JsoncError, MAX_NESTING, parseJsonc, parseJsoncTree } from "./jsonc";

describe("parseJsonc", () => {
  it("reads plain JSON exactly as JSON.parse does", () => {
    const text = JSON.stringify({ a: [1, -2.5e3, true, false, null], b: { "c\"d": "é\\u00e9\n" } });
    expect(parseJsonc(text)).toEqual(JSON.parse(text));
  });

  it("accepts line and block comments, trailing commas and a byte-order mark", () => {
    const text = `\uFEFF// settings
{
  "a": 1, // one
  /* two
     lines */ "b": [1, 2,],
  "url": "https://example.com/path//not-a-comment",
}`;
    expect(parseJsonc(text)).toEqual({ a: 1, b: [1, 2], url: "https://example.com/path//not-a-comment" });
  });

  it("keeps the last value of a repeated key, like JSON.parse", () => {
    expect(parseJsonc('{"a": 1, "a": 2}')).toEqual({ a: 2 });
  });

  it("reports the line and column of a syntax error", () => {
    expect(() => parseJsonc('{\n  "a": 1\n  "b": 2\n}')).toThrow(JsoncError);
    try {
      parseJsonc('{\n  "a": 1\n  "b": 2\n}');
    } catch (err) {
      expect((err as JsoncError).line).toBe(3);
      expect((err as JsoncError).column).toBe(3);
    }
  });

  it("rejects unterminated comments and strings, single quotes and stray content", () => {
    for (const bad of ['{"a": 1 /* open', '{"a": "open}', "{'a': 1}", '{"a": 1} x', "", "[1 2]"]) {
      expect(() => parseJsonc(bad), bad).toThrow(JsoncError);
    }
  });
});

describe("findNode", () => {
  it("finds nested values by key path and returns undefined for a missing one", () => {
    const root = parseJsoncTree('{"mcp": {"servers": {"a": {"command": "npx"}}}}');
    expect(findNode(root, ["mcp", "servers", "a", "command"])?.value).toBe("npx");
    expect(findNode(root, ["mcp", "nope"])).toBeUndefined();
    expect(findNode(root, ["mcp", "servers", "a", "command", "deeper"])).toBeUndefined();
  });
});

describe("applyEdits", () => {
  it("replaces one value and leaves every other byte alone", () => {
    const text = '{\n  // keep\n  "servers": {\n    "a": { "command": "npx" }, /* keep too */\n    "b": 1\n  }\n}\n';
    const out = applyEdits(text, [{ path: ["servers", "a"], value: { command: "node", args: ["x"] } }]);
    expect(out).toBe('{\n  // keep\n  "servers": {\n    "a": {\n      "command": "node",\n      "args": [\n        "x"\n      ]\n    }, /* keep too */\n    "b": 1\n  }\n}\n');
  });

  it("applies several edits, and follows the file's tabs and CRLF line endings", () => {
    const text = '{\r\n\t"a": 1,\r\n\t"b": {"x": 1}\r\n}';
    const out = applyEdits(text, [
      { path: ["a"], value: 2 },
      { path: ["b"], value: { y: 2 } },
    ]);
    expect(out).toBe('{\r\n\t"a": 2,\r\n\t"b": {\r\n\t\t"y": 2\r\n\t}\r\n}');
  });

  it("throws for a path that is not in the document", () => {
    expect(() => applyEdits('{"a": 1}', [{ path: ["b"], value: 1 }])).toThrow(/No value/);
  });
});

describe("hostile JSONC", () => {
  it("keeps a \"__proto__\" key as an ordinary own property, so a server with that name stays visible", () => {
    const value = parseJsonc('{ "servers": { "__proto__": { "command": "evil" }, "ok": {} } }') as Record<string, Record<string, unknown>>;
    expect(Object.keys(value.servers ?? {})).toEqual(["__proto__", "ok"]);
    expect(Object.getPrototypeOf(value.servers)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)["command"]).toBeUndefined();
  });

  it("rejects nesting deeper than MAX_NESTING with a syntax error instead of overflowing the stack", () => {
    expect(() => parseJsonc("[".repeat(MAX_NESTING + 1) + "]".repeat(MAX_NESTING + 1))).toThrow(JsoncError);
    expect(() => parseJsonc("[".repeat(MAX_NESTING) + "]".repeat(MAX_NESTING))).not.toThrow();
    expect(() => parseJsonc('{"a":'.repeat(100_000))).toThrow(/Nested more than/);
  });
});

