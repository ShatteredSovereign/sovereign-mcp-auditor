import { describe, expect, it } from "vitest";
import { MAX_TOML_CHARS, MAX_TOML_DEPTH, parseTomlSubset, TomlSubsetError } from "./tomlSubset";

const bad = (text: string) => expect(() => parseTomlSubset(text)).toThrow(TomlSubsetError);

describe("parseTomlSubset", () => {
  it("reads Grok Build's documented config.toml example", () => {
    const text = [
      "[models]",
      'default = "grok-build"',
      "",
      "[mcp_servers.filesystem]",
      'command = "npx"',
      'args = ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/allowed/directory"]',
      "enabled = true",
      "startup_timeout_sec = 30",
      "",
      "[mcp_servers.linear]",
      'url = "https://mcp.linear.app/mcp"',
      "headers = { \"Authorization\" = \"Bearer token\", \"x-mcp-session-id\" = \"{{session_id}}\" }",
      "",
      "[ui]",
      "compact_mode = false",
    ].join("\n");
    expect(parseTomlSubset(text)).toEqual({
      models: { default: "grok-build" },
      mcp_servers: {
        filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/allowed/directory"], enabled: true, startup_timeout_sec: 30 },
        linear: { url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer token", "x-mcp-session-id": "{{session_id}}" } },
      },
      ui: { compact_mode: false },
    });
  });

  it("reads dotted keys, quoted keys, implicit tables and CRLF line endings", () => {
    const v = parseTomlSubset('mcp_servers.a.command = "x"\r\nmcp_servers.a.env.KEY = \'v\'\r\n"quoted key" = 1\r\n\'lit.key\' = 2\r\n[a.b.c]\r\nz = 3\r\n');
    expect(v).toEqual({ mcp_servers: { a: { command: "x", env: { KEY: "v" } } }, "quoted key": 1, "lit.key": 2, a: { b: { c: { z: 3 } } } });
  });

  it("reads strings: escapes, multi-line forms, literal strings and a leading BOM", () => {
    const v = parseTomlSubset('\uFEFFa = "q\\u00e9\\U0001F600\\t\\\\\\"\\b\\f\\r"\nb = """\nline1\nline2 """\nc = \'C:\\raw\'\nd = \'\'\'x\'\' y\'\'\'\ne = """one"" two"""\nf = """\\\n   trimmed"""\n');
    expect(v).toEqual({ a: 'q\u00e9\u{1F600}\t\\"\b\f\r', b: "line1\nline2 ", c: "C:\\raw", d: "x'' y", e: 'one"" two', f: "trimmed" });
  });

  it("reads numbers, booleans and date-times (kept as text)", () => {
    const v = parseTomlSubset("a = [0x1f, 0o17, 0b101, 1_000, -5, +7, 1.5e3, 3.25]\nb = [inf, -inf, nan]\nc = 1979-05-27T07:32:00Z\nd = 07:32:00\ne = false\n");
    expect(v["a"]).toEqual([31, 15, 5, 1000, -5, 7, 1500, 3.25]);
    expect((v["b"] as number[])[0]).toBe(Infinity);
    expect((v["b"] as number[])[1]).toBe(-Infinity);
    expect((v["b"] as number[])[2]).toBeNaN();
    expect([v["c"], v["d"], v["e"]]).toEqual(["1979-05-27T07:32:00Z", "07:32:00", false]);
  });

  it("reads arrays and inline tables spread over lines, with comments", () => {
    const v = parseTomlSubset("x = [\n  1, # one\n\n  2,\n]\ny = { a = 1, b = [true, { c = 'd' }] }\n# only a comment\n");
    expect(v).toEqual({ x: [1, 2], y: { a: 1, b: [true, { c: "d" }] } });
  });

  it("reads arrays of tables, including sub-tables of the latest element", () => {
    expect(parseTomlSubset('[[products]]\nname = "a"\n[[products]]\nname = "b"\n[products.sub]\nk = 1\n')).toEqual({ products: [{ name: "a" }, { name: "b", sub: { k: 1 } }] });
  });

  it("keeps __proto__ as an ordinary own property", () => {
    const v = parseTomlSubset('[__proto__]\npolluted = true\n[mcp_servers.__proto__]\ncommand = "x"\nconstructor = 1\n');
    expect(Object.prototype.hasOwnProperty.call(v, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    const servers = v["mcp_servers"] as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(servers, "__proto__")).toBe(true);
  });

  it.each([
    ["a duplicate key", "a = 1\na = 2\n"],
    ["a table defined twice", "[a]\n[a]\n"],
    ["a value redefined as a table", "a = 1\n[a]\n"],
    ["a table redefined as a value", "a.b = 1\na = 2\n"],
    ["an inline table extended by a dotted key", "a = { b = 1 }\na.c = 2\n"],
    ["an inline table extended by a header", "a = { b = 1 }\n[a.c]\n"],
    ["text after a value", "a = 1 2\n"],
    ["a missing equals sign", "a 1\n"],
    ["a missing key", "= 1\n"],
    ["an unclosed basic string", 'a = "x\n'],
    ["an unclosed literal string", "a = 'x\n"],
    ["an unclosed multi-line string", 'a = """x\n'],
    ["an unclosed multi-line literal string", "a = '''x\n"],
    ["an unclosed array", "a = [1,\n"],
    ["an unclosed inline table", "a = { b = 1\n"],
    ["a trailing comma in an inline table", "a = { b = 1, }\n"],
    ["a newline inside an inline table", "a = { b = 1,\n c = 2 }\n"],
    ["a missing comma in an array", "a = [1 2]\n"],
    ["an unknown escape", 'a = "\\q"\n'],
    ["a bad unicode escape", 'a = "\\u12"\n'],
    ["a surrogate unicode escape", 'a = "\\uD800"\n'],
    ["a newline in a single-line literal string", "a = 'x\ny'\n"],
    ["a control character in a string", 'a = "x\u0001"\n'],
    ["a bare carriage return", "a = 1\rb = 2\n"],
    ["a value that is not a value", "a = hello\n"],
    ["an unclosed header", "[a\n"],
    ["an unclosed array header", "[[a]\n"],
    ["an array of tables over a table", "[a]\n[[a]]\n"],
    ["a table over an array of tables", "[[a]]\n[a]\n"],
    ["too many quotes ending a multi-line string", 'a = """""""""\n'],
  ])("rejects %s", (_name, text) => { expect(() => parseTomlSubset(text)).toThrow(TomlSubsetError); });

  it("reports the line and column of an error", () => {
    try {
      parseTomlSubset("a = 1\nb = 2\nc = ?\n");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TomlSubsetError);
      expect((err as TomlSubsetError).line).toBe(3);
      expect((err as TomlSubsetError).message).toContain("line 3, column 5");
    }
  });

  it("refuses nesting deeper than the depth bound instead of overflowing the stack", () => {
    bad("a = " + "[".repeat(MAX_TOML_DEPTH + 1) + "]".repeat(MAX_TOML_DEPTH + 1));
    bad("a = " + "{b = ".repeat(MAX_TOML_DEPTH + 1) + "1" + "}".repeat(MAX_TOML_DEPTH + 1));
    bad("a" + ".b".repeat(MAX_TOML_DEPTH + 1) + " = 1");
    bad("[" + "a.".repeat(MAX_TOML_DEPTH + 1) + "a]\n");
    expect(parseTomlSubset("a = " + "[".repeat(50) + "]".repeat(50))).toHaveProperty("a");
  });

  it("refuses input longer than the size bound", () => {
    expect(() => parseTomlSubset('a = "' + "x".repeat(MAX_TOML_CHARS) + '"')).toThrow(TomlSubsetError);
  });

  it("parses a large flat file in linear time", () => {
    const text = Array.from({ length: 200_000 }, (_, i) => "k" + i + " = " + i).join("\n");
    const start = performance.now();
    expect(Object.keys(parseTomlSubset(text))).toHaveLength(200_000);
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});
