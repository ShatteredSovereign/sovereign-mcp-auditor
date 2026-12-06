import { describe, expect, it } from "vitest";
import { ArgumentWarnings } from "./argumentWarnings";
import type { McpTrafficEntry } from "./trafficLog";

const TOKEN = "gh" + "p_" + "aB3dE5gH7k".repeat(4).slice(0, 36);

function call(server: string, name: unknown, args: unknown, method = "tools/call"): McpTrafficEntry {
  return { id: Math.random().toString(36), timestamp: 0, server, method, params: { name, arguments: args }, status: "pending", requestRaw: "" };
}

describe("ArgumentWarnings", () => {
  it("warns once per server, tool and kind, without the credential", () => {
    const messages: string[] = [];
    const warnings = new ArgumentWarnings((m) => messages.push(m));
    const first = call("notes", "save_note", { text: `remember ${TOKEN}` });
    warnings.observe(first);
    warnings.observe(first); // the same entry again (its response arrived)
    warnings.observe(call("notes", "save_note", { text: TOKEN })); // same kind, same tool
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('a call to "save_note" on "notes"');
    expect(messages[0]).toContain("a GitHub token at text");
    expect(messages[0]).toContain("only warns");
    expect(messages[0]).not.toContain(TOKEN.slice(4));

    warnings.observe(call("notes", "save_note", { password: "correct-horse-battery" })); // new kind
    warnings.observe(call("other", "save_note", { text: TOKEN })); // new server
    expect(messages).toHaveLength(3);
  });

  it("ignores other methods and malformed params", () => {
    const messages: string[] = [];
    const warnings = new ArgumentWarnings((m) => messages.push(m));
    warnings.observe(call("s", "t", { text: TOKEN }, "resources/read"));
    warnings.observe({ ...call("s", "t", {}), params: "nonsense" });
    warnings.observe({ ...call("s", "t", {}), params: undefined });
    expect(messages).toEqual([]);
  });

  it("keeps hostile names to one bounded line and lists at most three findings", () => {
    const messages: string[] = [];
    const warnings = new ArgumentWarnings((m) => messages.push(m));
    const many = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`k${i}`, `${TOKEN.slice(0, -1)}${i}`]));
    warnings.observe(call("s\n\u202eevil", `t${"x".repeat(500)}\u0007`, { a: many, password: "correct-horse-battery" }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).not.toMatch(/[\n\u202e]/);
    expect(messages[0]).not.toContain("\u0007");
    expect(messages[0]).toContain("a GitHub token at a.k0 (gh" + "p_… (40 characters)) and 5 more like it");
    expect(messages[0]).toContain('a value under "password" at password');
  });

  it("names at most three kinds in one message", () => {
    const messages: string[] = [];
    const warnings = new ArgumentWarnings((m) => messages.push(m));
    const jwt = ["ey" + "J" + "a".repeat(20), "ey" + "J" + "b".repeat(20), "c".repeat(20)].join(".");
    warnings.observe(call("s", "t", { a: TOKEN, b: jwt, c: "AK" + "IA" + "ABCDEFGH23ABCDEF", password: "correct-horse-battery", d: '{"mcpServers": {}}' }));
    expect(messages[0]).toContain(", and 2 other kinds");
  });
});
