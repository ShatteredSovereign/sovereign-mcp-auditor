import { describe, expect, it } from "vitest";
import { Json5Error, parseJson5 } from "./json5";
import { MAX_NESTING } from "./jsonc";

describe("parseJson5", () => {
  it("reads plain JSON exactly as JSON.parse does", () => {
    const text = '{"a": [1, 2.5, -3e2, true, false, null, "x\\u00e9\\n"], "b": {}}';
    expect(parseJson5(text)).toEqual(JSON.parse(text));
  });

  it("reads OpenClaw's documented mcp.servers example", () => {
    const text = `// ~/.openclaw/openclaw.json
    {
      mcp: {
        servers: {
          docs: { command: "uvx", args: ["mcp-server-fetch"] },
          remote: {
            url: 'https://example.com/mcp',
            transport: "streamable-http", // streamable-http | sse
            requestTimeoutMs: 20000,
            headers: { Authorization: "Bearer \${MCP_REMOTE_TOKEN}" },
          },
        },
      },
    }`;
    expect(parseJson5(text)).toEqual({
      mcp: {
        servers: {
          docs: { command: "uvx", args: ["mcp-server-fetch"] },
          remote: { url: "https://example.com/mcp", transport: "streamable-http", requestTimeoutMs: 20000, headers: { Authorization: "Bearer ${MCP_REMOTE_TOKEN}" } },
        },
      },
    });
  });

  it("reads the rest of JSON5: hex, signs, bare decimal points, Infinity, NaN, escapes, line continuations, BOM", () => {
    const value = parseJson5("\uFEFF{ h: 0xFF, n: -0x10, p: +1, l: .5, t: 5., i: -Infinity, z: NaN, s: 'it\\'s \\x41\\\n!', $k_1: 1, 'q': \"\\0\" }") as Record<string, number | string>;
    expect(value).toMatchObject({ h: 255, n: -16, p: 1, l: 0.5, t: 5, i: -Infinity, s: "it's A!", $k_1: 1, q: "\0" });
    expect(Number.isNaN(value.z)).toBe(true);
  });

  it("keeps the last value of a repeated key and a __proto__ key as an own property", () => {
    const value = parseJson5('{ a: 1, a: 2, __proto__: { command: "x" } }') as Record<string, unknown>;
    expect(value.a).toBe(2);
    expect(Object.keys(value)).toEqual(["a", "__proto__"]);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  });

  it("reports syntax errors with a line and column", () => {
    expect(() => parseJson5("{\n  a: ,\n}")).toThrow(/line 2, column 6/);
    for (const bad of ["{ a: 1", "{ a b }", "'unterminated", "[1 2]", "{ 1a: 2 }", "'\\01'", "/* open", "{} extra", "'\\xZZ'", ""]) {
      expect(() => parseJson5(bad), bad).toThrow(Json5Error);
    }
  });

  it("rejects nesting deeper than MAX_NESTING without overflowing the stack", () => {
    expect(() => parseJson5("{a:".repeat(MAX_NESTING + 1) + "1" + "}".repeat(MAX_NESTING + 1))).toThrow(/Nested more than/);
    expect(() => parseJson5("[".repeat(1_000_000))).toThrow(Json5Error);
  });
});
