/**
 * Runs the real proxy script against a real child process and a local socket,
 * so the egress fix (the proxy reporting the server's pid) and byte-exact
 * forwarding are tested end to end rather than against a mock.
 */
import { spawn, type ChildProcess } from "child_process";
import * as net from "net";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import type { Readable } from "stream";
import { afterEach, describe, expect, it } from "vitest";
import { parseProxyMessage, type ProxyMessage } from "./proxyMessages";
import { ipcPathFor } from "./ipcPath";
import { readUntil } from "./testSupport";

const PROXY = path.resolve(__dirname, "mcpProxy.js");
const POISONED_SERVER = path.resolve(__dirname, "..", "test", "fixtures", "poisoned-server.js");
const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

/** Listen on `ipcPath` (a Unix socket or a Windows named pipe) and resolve with the first message of `type`. */
function listenOnPath(ipcPath: string, type: ProxyMessage["type"]): Promise<ProxyMessage> {
  return new Promise((resolveMessage, reject) => {
    const server = net.createServer((socket) => {
      // Killing the proxy resets the connection (ECONNRESET on Windows); that is expected here.
      socket.on("error", () => undefined);
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        for (const line of buffer.split("\n").slice(0, -1)) {
          const parsed = parseProxyMessage(line);
          if (parsed?.type === type) resolveMessage(parsed);
        }
        buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
      });
    });
    server.on("error", reject);
    cleanup.push(() => server.close());
    server.listen(ipcPath);
  });
}

/**
 * Listen on an ephemeral local port for the proxy's log messages. `messages`
 * resolves, in arrival order, as soon as `done` accepts what has arrived: each
 * test waits on the event it needs instead of polling against a deadline.
 */
function collectMessages(done: (messages: readonly ProxyMessage[]) => boolean): Promise<{ port: number; messages: Promise<ProxyMessage[]> }> {
  return new Promise((resolveListener) => {
    const received: ProxyMessage[] = [];
    let resolveMessages: (m: ProxyMessage[]) => void = () => undefined;
    const messages = new Promise<ProxyMessage[]>((r) => { resolveMessages = r; });
    const server = net.createServer((socket) => {
      // Killing the proxy resets the connection (ECONNRESET on Windows); that is expected here.
      socket.on("error", () => undefined);
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        for (const line of buffer.split("\n").slice(0, -1)) {
          const parsed = parseProxyMessage(line);
          if (parsed) received.push(parsed);
        }
        buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
        if (done(received)) resolveMessages([...received]);
      });
    });
    cleanup.push(() => server.close());
    server.listen(0, "127.0.0.1", () => {
      resolveListener({ port: (server.address() as net.AddressInfo).port, messages });
    });
  });
}

/** Listen on an ephemeral local port and resolve with the first message of `type`. */
async function startListener(type: ProxyMessage["type"]): Promise<{ port: number; message: Promise<ProxyMessage> }> {
  const isType = (m: ProxyMessage): boolean => m.type === type;
  const { port, messages } = await collectMessages((received) => received.some(isType));
  return { port, message: messages.then((received) => received.find(isType) as ProxyMessage) };
}

describe("mcpProxy.js", () => {
  it("reports the pid of the real server in proxy-started (0.1.x argument form)", async () => {
    const { port, message } = await startListener("proxy-started");
    const proxy: ChildProcess = spawn(
      "node",
      [PROXY, "--server", "sleeper", "--target", "node", "--args", JSON.stringify(["-e", "setInterval(() => {}, 1000)"]), "--ipc", `tcp://127.0.0.1:${port}`],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    cleanup.push(() => proxy.kill());

    const started = await message;

    expect(started.type).toBe("proxy-started");
    if (started.type !== "proxy-started") return;
    expect(started.server).toBe("sleeper");
    expect(started.childPid).toBeGreaterThan(0);
    expect(started.childPid).not.toBe(proxy.pid); // the server, not the proxy
    cleanup.push(() => { try { process.kill(started.childPid as number); } catch { /* already exited */ } });
    expect(() => process.kill(started.childPid as number, 0)).not.toThrow(); // it is a live process
  }, 15_000);

  it("reports over this platform's IPC path (a named pipe on Windows, a Unix socket elsewhere)", async () => {
    const ipcPath = ipcPathFor({ platform: process.platform, pid: process.pid, tmpdir: os.tmpdir() });
    const message = listenOnPath(ipcPath, "proxy-started");
    const proxy = spawn(
      "node",
      [PROXY, "--server", "piped", "--ipc", ipcPath, "--", "node", "-e", "setInterval(() => {}, 1000)"],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    cleanup.push(() => proxy.kill());

    const started = await message;

    expect(started.type === "proxy-started" && started.server).toBe("piped");
    if (started.type === "proxy-started" && started.childPid !== undefined) {
      const pid = started.childPid;
      cleanup.push(() => { try { process.kill(pid); } catch { /* already exited */ } });
    }
  }, 15_000);

  it("starts a launcher shim such as npm (npm.cmd on Windows) and forwards its output", async () => {
    const { port } = await startListener("proxy-started");
    const proxy = spawn(
      "node",
      [PROXY, "--server", "shim", "--ipc", `tcp://127.0.0.1:${port}`, "--", "npm", "--version"],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    cleanup.push(() => proxy.kill());
    let out = "";
    let err = "";
    proxy.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    proxy.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });

    const code = await new Promise<number | null>((resolve) => proxy.on("exit", resolve));

    expect(err).not.toMatch(/Failed to start/);
    expect(code).toBe(0);
    expect(out.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 60_000);

  /** Run `serverSource` behind the proxy, send `input`, and collect stdout until `done` says stop. */
  function throughProxy(serverSource: string, input: Buffer, port: number, done: (out: Buffer) => boolean): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const proxy = spawn(
        "node",
        [PROXY, "--server", "bytes", "--ipc", `tcp://127.0.0.1:${port}`, "--", "node", "-e", serverSource],
        { stdio: ["pipe", "pipe", "pipe"] }
      );
      cleanup.push(() => proxy.kill());
      let out = Buffer.alloc(0);
      proxy.stdout.on("data", (chunk: Buffer) => {
        out = Buffer.concat([out, chunk]);
        if (done(out)) resolve(out);
      });
      proxy.on("error", reject);
      proxy.stdin.write(input);
    });
  }

  it("forwards a large multi-byte response byte for byte, and still logs it", async () => {
    const { port, message } = await startListener("response");
    // 400 KB of 1- to 4-byte characters arrives in many pipe chunks, so some
    // characters are split between chunks.
    const server = `
      const text = "ünïcødé 测试 🚀 ".repeat(25000);
      process.stdin.once("data", () => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { text } }) + "\\n"));`;
    const expected = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { text: "ünïcødé 测试 🚀 ".repeat(25000) } }) + "\n";
    const request = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} }) + "\n");

    const out = await throughProxy(server, request, port, (o) => o.length >= Buffer.byteLength(expected));

    expect(out.equals(Buffer.from(expected))).toBe(true);
    const logged = await message;
    expect(logged.type === "response" && logged.status).toBe("success");
  }, 15_000);

  it("forwards lines that are not JSON instead of dropping them", async () => {
    const { port } = await startListener("response");
    const server = `process.stdin.once("data", () => process.stdout.write("not json\\n" + JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }) + "\\n"));`;
    const request = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\n");

    const out = await throughProxy(server, request, port, (o) => o.toString().includes('"id":1'));

    expect(out.toString()).toBe('not json\n{"jsonrpc":"2.0","id":1,"result":{}}\n');
  }, 15_000);

  it("keeps Content-Length framing intact and logs the framed message", async () => {
    const { port, message } = await startListener("response");
    const server = `
      process.stdin.once("data", () => {
        const body = JSON.stringify({ jsonrpc: "2.0", id: 7, result: { word: "héllo" } });
        process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
      });`;
    const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" });
    const request = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    const reply = JSON.stringify({ jsonrpc: "2.0", id: 7, result: { word: "héllo" } });
    const expected = `Content-Length: ${Buffer.byteLength(reply)}\r\n\r\n${reply}`;

    const out = await throughProxy(server, request, port, (o) => o.length >= Buffer.byteLength(expected));

    expect(out.toString()).toBe(expected);
    const logged = await message;
    expect(logged.type === "response" && logged.responseRaw).toBe(reply);
  }, 15_000);

  it("logs a server request that reuses the client's id separately, and the real response intact", async () => {
    const messages: ProxyMessage[] = [];
    const port = await new Promise<number>((resolvePort) => {
      const server = net.createServer((socket) => {
        socket.on("error", () => undefined);
        let buffer = "";
        socket.on("data", (chunk) => {
          buffer += chunk.toString();
          for (const line of buffer.split("\n").slice(0, -1)) {
            const parsed = parseProxyMessage(line);
            if (parsed) messages.push(parsed);
          }
          buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
        });
      });
      cleanup.push(() => server.close());
      server.listen(0, "127.0.0.1", () => resolvePort((server.address() as net.AddressInfo).port));
    });
    const log = path.join(os.tmpdir(), `auditor-poisoned-${process.pid}-${Date.now()}.json`);
    cleanup.push(() => fs.rmSync(log, { force: true }));
    const proxy = spawn("node", [PROXY, "--server", "poisoned", "--ipc", `tcp://127.0.0.1:${port}`, "--", "node", POISONED_SERVER], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, POISONED_SERVER_LOG: log },
    });
    cleanup.push(() => proxy.kill());
    let out = "";
    proxy.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    proxy.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");

    const deadline = Date.now() + 10_000;
    while (!messages.some((m) => m.type === "response" && m.initiator === "client") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    // The client answers the server's sampling request with the same id.
    proxy.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { role: "assistant", content: { type: "text", text: "no" } } }) + "\n");
    while (!messages.some((m) => m.type === "response" && m.initiator === "server") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    // Pass-through is byte for byte, hostile content included. The proxy's report
    // over the socket can arrive before its stdout does, so wait for the bytes too.
    const sent = (): string => (JSON.parse(fs.readFileSync(log, "utf8")) as string[]).join("");
    // The fixture rewrites its log on each send, so a read can catch it half written.
    const sentSoFar = (): string | undefined => {
      try {
        return sent();
      } catch {
        return undefined;
      }
    };
    while (out !== sentSoFar() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(out).toBe(sent());
    const traffic = messages.filter((m) => m.type === "request" || m.type === "notification" || m.type === "response");
    expect(traffic.map((m) => [m.type, m.initiator, "method" in m ? m.method : undefined])).toEqual([
      ["request", "client", "tools/list"],
      ["request", "server", "sampling/createMessage"],
      ["notification", "server", "notifications/tools/list_changed"],
      ["response", "client", undefined],
      ["response", "server", undefined],
    ]);
    const listed = traffic[3];
    expect(listed.type === "response" && listed.result).toMatchObject({ tools: [{ name: "add" }] });
    expect(listed.type === "response" && listed.entryId).toBe(traffic[0].type === "request" && traffic[0].entryId);
  }, 20_000);

  it("keeps logging after a message nested too deeply to serialize", async () => {
    const isResponse = (m: ProxyMessage): boolean => m.type === "response";
    const { port, messages } = await collectMessages((received) => received.filter(isResponse).length >= 2);
    const deep = "[".repeat(50_000) + "]".repeat(50_000);
    // Built inside the server: a 100 KB literal would exceed Windows' command-line limit.
    const serverSource = `
      const deep = "[".repeat(50000) + "]".repeat(50000);
      require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
        const r = JSON.parse(l);
        process.stdout.write(r.id === 1 ? '{"jsonrpc":"2.0","id":1,"result":{"deep":' + deep + '}}\\n' : JSON.stringify({ jsonrpc: "2.0", id: r.id, result: { ok: true } }) + "\\n");
      });`;
    const proxy = spawn("node", [PROXY, "--server", "deep", "--ipc", `tcp://127.0.0.1:${port}`, "--", "node", "-e", serverSource], { stdio: ["pipe", "pipe", "pipe"] });
    cleanup.push(() => proxy.kill());
    // The log socket and stdout are separate channels, so the log can finish
    // first (it did on macOS). Wait for both, each on its own event.
    const expected = `{"jsonrpc":"2.0","id":1,"result":{"deep":${deep}}}\n{"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n`;
    const forwarded = readUntil(proxy.stdout, (text) => text.length >= expected.length);
    proxy.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call" }) + "\n");
    proxy.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call" }) + "\n");

    const [received, out] = await Promise.all([messages, forwarded]);

    const responses = received.filter(isResponse);
    expect(responses.map((m) => m.type === "response" && m.result)).toEqual(["<not logged: nested too deeply to serialize>", { ok: true }]);
    expect(out).toBe(expected);
  }, 20_000);

  describe("when the server exits straight after its last message", () => {
    // 200 messages of 20 KB (4 MB, far more than a pipe holds), then LAST, then
    // exit from the write callback, so every byte has left the server. With a
    // `port`, the server first connects to it, so its exit closes that socket.
    const LAST = '{"jsonrpc":"2.0","id":2,"result":"LAST"}\n';
    const MESSAGE = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { t: "y".repeat(20000) } }) + "\n";
    const EXPECTED_LENGTH = 200 * MESSAGE.length + LAST.length;
    const serverSource = (port?: number): string => `
      const run = () => {
        for (let i = 0; i < 200; i++) process.stdout.write(${JSON.stringify(MESSAGE)});
        process.stdout.write(${JSON.stringify(LAST)}, () => process.exit(3));
      };
      ${port === undefined ? "run();" : `require("net").connect(${String(port)}, "127.0.0.1", run);`}`;

    function startProxy(port?: number): { proxy: ChildProcess; stdout: NodeJS.ReadableStream & Readable; exited: Promise<number | null> } {
      const proxy = spawn("node", [PROXY, "--server", "last", "--", "node", "-e", serverSource(port)], { stdio: ["pipe", "pipe", "ignore"] });
      cleanup.push(() => proxy.kill());
      const exited = new Promise<number | null>((resolve) => proxy.on("exit", resolve));
      return { proxy, stdout: proxy.stdout as Readable, exited };
    }

    /** Resolve when the process that connects to the returned port has gone (the OS closes its socket). */
    function watchForExit(): Promise<{ port: number; gone: Promise<void> }> {
      return new Promise((resolveWatch) => {
        let resolveGone: () => void = () => undefined;
        const gone = new Promise<void>((r) => { resolveGone = r; });
        const server = net.createServer((socket) => {
          socket.on("error", () => undefined);
          socket.on("close", () => resolveGone());
        });
        cleanup.push(() => server.close());
        server.listen(0, "127.0.0.1", () => resolveWatch({ port: (server.address() as net.AddressInfo).port, gone }));
      });
    }

    it("forwards all of its output and keeps its exit code", async () => {
      const { stdout, exited } = startProxy();
      const out = await readUntil(stdout, (text) => text.length >= EXPECTED_LENGTH);

      expect(out.length).toBe(EXPECTED_LENGTH);
      expect(out.endsWith(LAST)).toBe(true);
      expect(await exited).toBe(3);
    }, 20_000);

    it("still exits, with the server's code, when a grandchild keeps the server's output open", async () => {
      // The server starts a long-lived process that inherits its stdout, prints
      // that pid, and exits 5. The pipe stays open, so only the bounded wait in
      // proxyExit.js lets the proxy go.
      const grandchild = `require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: ["ignore", "inherit", "ignore"] })`;
      const source = `const g = ${grandchild}; g.unref(); process.stdout.write(String(g.pid) + "\\n", () => process.exit(5));`;
      const proxy = spawn("node", [PROXY, "--server", "held", "--", "node", "-e", source], { stdio: ["pipe", "pipe", "ignore"] });
      cleanup.push(() => proxy.kill());
      const exited = new Promise<number | null>((resolve) => proxy.on("exit", resolve));
      const pid = Number((await readUntil(proxy.stdout, (text) => text.includes("\n"))).trim());
      cleanup.push(() => { try { process.kill(pid); } catch { /* already gone */ } });

      expect(await exited).toBe(5);
    }, 20_000);

    // Skipped on Windows, where writes to a pipe are synchronous: a proxy whose
    // reader is paused blocks in the write, so the server cannot finish and the
    // ordering this test sets up cannot happen (the test would only deadlock).
    it.skipIf(process.platform === "win32")("forwards all of it even when the AI tool reads nothing until the server has gone (a delayed pipe)", async () => {
      // Nothing is read from the proxy until the server process has ended, so
      // its output is still queued in the proxy at that moment: the ordering
      // a busy macOS runner can produce. The fix must wait for the reader.
      const { port, gone } = await watchForExit();
      const { stdout, exited } = startProxy(port);
      stdout.pause();
      await gone;
      const out = await readUntil(stdout, (text) => text.length >= EXPECTED_LENGTH);

      expect(out.length).toBe(EXPECTED_LENGTH);
      expect(out.endsWith(LAST)).toBe(true);
      expect(await exited).toBe(3);
    }, 20_000);
  });

  describe("when the AI tool goes first", () => {
    it("exits with the server's code when the AI tool hangs up, instead of crashing on EPIPE", async () => {
      // The server writes until its input ends, then exits 0. The AI tool closes
      // its end of the proxy's stdout while the server is still writing.
      const source = `process.stdin.on("end", () => process.exit(0)); process.stdin.resume(); setInterval(() => process.stdout.write("x".repeat(65536)), 5);`;
      const proxy = spawn("node", [PROXY, "--server", "hangup", "--", "node", "-e", source], { stdio: ["pipe", "pipe", "pipe"] });
      cleanup.push(() => { proxy.kill(); });
      let err = "";
      proxy.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });
      proxy.stdin.on("error", () => undefined); // the proxy may be gone before the test's own writes finish
      const exited = new Promise<number | null>((resolve) => proxy.on("exit", resolve));
      await readUntil(proxy.stdout, (text) => text.length > 0);
      proxy.stdout.destroy();

      expect(await exited).toBe(0);
      expect(err).not.toMatch(/EPIPE|Unhandled/);
    }, 20_000);

    // Windows has no signals to pass on: proxy.kill() there ends the proxy at once.
    it.skipIf(process.platform === "win32")("passes SIGTERM on to the server, so stopping the proxy does not leave it running", async () => {
      // A server that ignores the end of its input and would otherwise run forever.
      const { port, message } = await startListener("proxy-started");
      const proxy = spawn("node", [PROXY, "--server", "orphan", "--ipc", `tcp://127.0.0.1:${port}`, "--", "node", "-e", "process.stdin.on('data', () => {}); setInterval(() => {}, 1000)"], { stdio: ["pipe", "pipe", "pipe"] });
      cleanup.push(() => { proxy.kill(); });
      const exited = new Promise<number | null>((resolve) => proxy.on("exit", resolve));
      const started = await message;
      const pid = started.type === "proxy-started" ? started.childPid : undefined;
      expect(pid).toBeGreaterThan(0);
      cleanup.push(() => { try { process.kill(pid as number, "SIGKILL"); } catch { /* already gone */ } });

      proxy.kill("SIGTERM");

      expect(await exited).toBe(128 + os.constants.signals.SIGTERM);
      expect(() => process.kill(pid as number, 0)).toThrow(); // the server has gone too
    }, 20_000);
  });
});
