import { describe, expect, it } from "vitest";
import { MAX_NESTING } from "./jsonc";
import { parseYamlSubset, UnreadableSection, YamlSubsetError } from "./yamlSubset";

describe("parseYamlSubset", () => {
  it("reads Hermes Agent's documented mcp_servers example", () => {
    const text = `# ~/.hermes/config.yaml
model: anthropic/claude-sonnet
mcp_servers:
  time:
    command: "uvx"
    args: ["mcp-server-time"]
  github:
    command: npx
    args:
      - -y
      - '@modelcontextprotocol/server-github'
    env:
      GITHUB_PERSONAL_ACCESS_TOKEN: "\${GITHUB_TOKEN}"
    enabled: yes
    timeout: 120
  remote:
    url: https://mcp.example.com/mcp   # trailing comment
    headers: { Authorization: "Bearer x" }
    transport: sse
`;
    expect(parseYamlSubset(text)).toEqual({
      model: "anthropic/claude-sonnet",
      mcp_servers: {
        time: { command: "uvx", args: ["mcp-server-time"] },
        github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "${GITHUB_TOKEN}" }, enabled: true, timeout: 120 },
        remote: { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer x" }, transport: "sse" },
      },
    });
  });

  it("types plain scalars as PyYAML's YAML 1.1 resolver does", () => {
    const value = parseYamlSubset("a:\n  t: on\n  f: Off\n  n: ~\n  e:\n  i: 0x1F\n  o: 017\n  x: 1_000\n  fl: 1.5\n  s: 'it''s'\n  d: \"tab\\there\\u00e9\"\n  y: y\n  ver: 1.2.3\n") as { a: Record<string, unknown> };
    expect(value.a).toEqual({ t: true, f: false, n: null, e: null, i: 31, o: 15, x: 1000, fl: 1.5, s: "it's", d: "tab\there\u00e9", y: "y", ver: "1.2.3" });
  });

  it("reads sequences of mappings, sequences at the key's own indent, and a leading ---", () => {
    const value = parseYamlSubset("---\nlist:\n- name: a\n  cmd: x\n-   name: b\nnested:\n  - - 1\n    - 2\n");
    expect(value).toEqual({ list: [{ name: "a", cmd: "x" }, { name: "b" }], nested: [[1, 2]] });
  });

  it("keeps '#' inside quotes and words, and drops it after white space", () => {
    expect(parseYamlSubset("k:\n  a: 'x # y'\n  b: x#y\n  c: x # y\n")).toEqual({ k: { a: "x # y", b: "x#y", c: "x" } });
  });

  it("marks a section that uses anchors, aliases, tags, block scalars, merges or multi-line values as unreadable", () => {
    const cases = [
      "mcp_servers:\n  a: &x {command: node}\n  b: *x\n",
      "mcp_servers:\n  a:\n    command: !!str node\n",
      "mcp_servers:\n  a:\n    command: |\n      node\n",
      "mcp_servers:\n  base: {command: node}\n  a:\n    <<: {command: x}\n",
      "mcp_servers:\n  a:\n    command: node\n      server.js\n",
      "mcp_servers:\n  a:\n    args: [one,\n      two]\n",
      "mcp_servers:\n  a:\n    command: \"node\n      x\"\n",
      "mcp_servers:\n  ? complex\n  : value\n",
      "mcp_servers:\n\ta: {}\n",
    ];
    for (const text of cases) {
      const value = parseYamlSubset(text).mcp_servers;
      expect(value, text).toBeInstanceOf(UnreadableSection);
    }
  });

  it("reads mcp_servers even when another section uses YAML it does not read", () => {
    const value = parseYamlSubset("system_prompt: |\n  You are helpful.\n  mcp_servers: not a key\nmcp_servers:\n  a: {command: node}\n");
    expect(value.system_prompt).toBeInstanceOf(UnreadableSection);
    expect(value.mcp_servers).toEqual({ a: { command: "node" } });
  });

  it("keeps the last of a repeated top-level key and a __proto__ key as an own property", () => {
    const value = parseYamlSubset("mcp_servers:\n  a: {}\nmcp_servers:\n  __proto__: {command: evil}\n") as Record<string, Record<string, unknown>>;
    expect(Object.keys(value.mcp_servers ?? {})).toEqual(["__proto__"]);
  });

  it("fails the whole file only when its top level is not a mapping or it holds several documents", () => {
    expect(() => parseYamlSubset("- a\n- b\n")).toThrow(YamlSubsetError);
    expect(() => parseYamlSubset("a: 1\n---\nb: 2\n")).toThrow(/More than one YAML document/);
    expect(() => parseYamlSubset("  indented: 1\n")).toThrow(YamlSubsetError);
    expect(parseYamlSubset("")).toEqual({});
    expect(parseYamlSubset("\uFEFF# only a comment\n")).toEqual({});
  });

  it("marks nesting deeper than MAX_NESTING as unreadable without overflowing the stack", () => {
    let text = "mcp_servers:\n";
    for (let i = 1; i <= MAX_NESTING + 2; i++) text += `${" ".repeat(i)}k:\n`;
    expect(parseYamlSubset(text).mcp_servers).toBeInstanceOf(UnreadableSection);
    expect(parseYamlSubset(`mcp_servers: ${"[".repeat(MAX_NESTING + 1)}${"]".repeat(MAX_NESTING + 1)}\n`).mcp_servers).toBeInstanceOf(UnreadableSection);
  });
});
