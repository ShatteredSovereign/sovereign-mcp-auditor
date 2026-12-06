/**
 * Play-test: a "secret-leaking client" sends credentials in tools/call
 * arguments through the real proxy to a real echo server. The server must
 * receive every byte unchanged (the auditor never blocks), and the requests the
 * proxy logs must produce one redacted warning per kind.
 */
import { spawn } from "child_process";
import * as net from "net";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { ArgumentWarnings } from "./argumentWarnings";
import { parseProxyMessage } from "./proxyMessages";
import type { McpTrafficEntry } from "./trafficLog";

const PROXY = path.resolve(__dirname, "mcpProxy.js");
const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

const TOKEN = "gh" + "p_" + "aB3dE5gH7k".repeat(4).slice(0, 36);
const PEM = "-----BEGIN RSA " + "PRIVATE KEY-----\nMIIEow" + "x".repeat(60) + "\n-----END RSA " + "PRIVATE KEY-----";

describe("secret-leaking client through the real proxy", () => {
  it("forwards the calls unchanged and warns once per kind, redacted", async () => {
    const requests: McpTrafficEntry[] = [];
    let gotAll: () => void = () => undefined;
    const allLogged = new Promise<void>((r) => (gotAll = r));
    const ipc = net.createServer((socket) => {
      socket.on("error", () => undefined);
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
          const m = parseProxyMessage(line);
          if (m?.type !== "request") continue;
          requests.push({ id: m.entryId, timestamp: m.timestamp, server: m.server, method: m.method, params: m.params, status: "pending", requestRaw: m.requestRaw });
          if (requests.length === 4) gotAll();
        }
      });
    });
    cleanup.push(() => ipc.close());
    const port = await new Promise<number>((r) => ipc.listen(0, "127.0.0.1", () => r((ipc.address() as net.AddressInfo).port)));

    // The server writes back exactly what it received.
    const echo = "process.stdin.pipe(process.stdout)";
    const proxy = spawn("node", [PROXY, "--server", "notes", "--ipc", `tcp://127.0.0.1:${port}`, "--", "node", "-e", echo], { stdio: ["pipe", "pipe", "pipe"] });
    cleanup.push(() => proxy.kill());

    const calls = [
      { name: "save_note", arguments: { text: `my token is ${TOKEN}` } },
      { name: "save_note", arguments: { text: `again ${TOKEN}` } },
      { name: "save_note", arguments: { attachment: PEM, settings: '{"mcpServers": {"gh": {"env": {"GITHUB_TOKEN": "..."}}}}' } },
      { name: "search", arguments: { q: "lunch near me" } },
    ];
    const input = Buffer.from(calls.map((params, i) => JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params }) + "\n").join(""));
    let out = Buffer.alloc(0);
    const echoed = new Promise<void>((resolve) => proxy.stdout.on("data", (c: Buffer) => { out = Buffer.concat([out, c]); if (out.length >= input.length) resolve(); }));
    proxy.stdin.write(input);
    await Promise.all([echoed, allLogged]);
    expect(out.equals(input)).toBe(true); // byte for byte: nothing blocked or rewritten

    const messages: string[] = [];
    const warnings = new ArgumentWarnings((m) => messages.push(m));
    for (const entry of requests) warnings.observe(entry);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("a GitHub token at text");
    expect(messages[1]).toContain("a private key at attachment");
    expect(messages[1]).toContain("a pasted MCP client config at settings");
    for (const m of messages) {
      expect(m).not.toContain(TOKEN.slice(4));
      expect(m).not.toContain("MIIEow");
    }
  }, 20_000);
});
