/**
 * The proxy's command line, read by proxyArgs.js (in the proxy) and by its
 * TypeScript copy in unwrapProxy.ts (in the extension host). Both must agree.
 */
import { createRequire } from "module";
import { describe, expect, it } from "vitest";
import { parseProxyArgs as parseInHost, type ProxyArgs } from "./unwrapProxy";

const { parseProxyArgs: parseInProxy } = createRequire(__filename)("./proxyArgs.js") as { parseProxyArgs: (argv: readonly string[]) => ProxyArgs };

const cases: Array<{ name: string; argv: string[]; expected: ProxyArgs }> = [
  {
    name: "current form",
    argv: ["--server", "files", "--ipc", "/tmp/a.sock", "--", "npx", "-y", "files", "${workspaceFolder}"],
    expected: { ok: true, server: "files", ipc: "/tmp/a.sock", command: "npx", args: ["-y", "files", "${workspaceFolder}"] },
  },
  {
    name: "Windows paths pass through untouched",
    argv: ["--server", "w", "--ipc", "\\\\.\\pipe\\a", "--", "C:\\tools\\server.exe", "C:\\data\\new"],
    expected: { ok: true, server: "w", ipc: "\\\\.\\pipe\\a", command: "C:\\tools\\server.exe", args: ["C:\\data\\new"] },
  },
  {
    name: "a server named -- is an option value, not the separator",
    argv: ["--server", "--", "--ipc", "p", "--", "node", "--", "x"],
    expected: { ok: true, server: "--", ipc: "p", command: "node", args: ["--", "x"] },
  },
  {
    name: "0.1.x form",
    argv: ["--server", "files", "--target", "npx", "--args", JSON.stringify(["-y", "files"]), "--ipc", "/tmp/a.sock"],
    expected: { ok: true, server: "files", ipc: "/tmp/a.sock", command: "npx", args: ["-y", "files"] },
  },
  {
    name: "0.1.x form whose arguments contain --",
    argv: ["--server", "s", "--target", "node", "--args", JSON.stringify(["--", "--target"]), "--ipc", "p"],
    expected: { ok: true, server: "s", ipc: "p", command: "node", args: ["--", "--target"] },
  },
  { name: "no command", argv: ["--server", "s", "--ipc", "p"], expected: { ok: false, error: "no server command (expected -- <command> [args...])" } },
  { name: "nothing after --", argv: ["--server", "s", "--"], expected: { ok: false, error: "no server command after --" } },
  { name: "bad JSON", argv: ["--target", "npx", "--args", "not-json"], expected: { ok: false, error: "--args is not valid JSON" } },
  { name: "non-string args", argv: ["--target", "npx", "--args", "[1]"], expected: { ok: false, error: "--args is not a JSON array of strings" } },
  { name: "stray word", argv: ["files", "--ipc", "p"], expected: { ok: false, error: 'unexpected argument "files"' } },
  { name: "option without a value", argv: ["--server"], expected: { ok: false, error: 'unexpected argument "--server"' } },
];

describe("parseProxyArgs", () => {
  for (const { name, argv, expected } of cases) {
    it(`${name}: proxy and extension host agree`, () => {
      expect(parseInProxy(argv)).toEqual(expected);
      expect(parseInHost(argv)).toEqual(expected);
    });
  }
});
