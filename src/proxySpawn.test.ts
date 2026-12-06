/**
 * How the proxy starts a server command, on each platform. Windows behaviour
 * is checked with an injected PATH and file list here, and for real on the
 * Windows CI runner by the proxy process tests.
 */
import { createRequire } from "module";
import { describe, expect, it } from "vitest";

interface SpawnPlan {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}
interface SpawnOptions {
  platform?: string;
  env?: Record<string, string>;
  cwd?: string;
  exists?: (file: string) => boolean;
}
const proxySpawn = createRequire(__filename)("./proxySpawn.js") as {
  resolveSpawn: (command: string, args: string[], options?: SpawnOptions) => SpawnPlan;
  escapeWindowsArgument: (arg: string, doubleEscape: boolean) => string;
};
const { resolveSpawn, escapeWindowsArgument } = proxySpawn;

const NODE_DIR = "C:\\Program Files\\nodejs";
const winEnv = { PATH: `C:\\Windows\\system32;${NODE_DIR}`, PATHEXT: ".COM;.EXE;.BAT;.CMD", ComSpec: "C:\\Windows\\system32\\cmd.exe" };
const files = new Set([
  `${NODE_DIR}\\node.exe`,
  `${NODE_DIR}\\npx.cmd`,
  "C:\\work\\node_modules\\.bin\\my-server.cmd",
]);
const exists = (file: string): boolean => files.has(file);
const onWindows = (command: string, args: string[]): SpawnPlan =>
  resolveSpawn(command, args, { platform: "win32", env: winEnv, cwd: "C:\\work", exists });

describe("resolveSpawn", () => {
  it("passes the command through unchanged on macOS and Linux", () => {
    for (const platform of ["linux", "darwin"]) {
      expect(resolveSpawn("npx", ["-y", "pkg"], { platform })).toEqual({ file: "npx", args: ["-y", "pkg"], windowsVerbatimArguments: false });
    }
  });

  it("runs an .exe found on PATH directly", () => {
    expect(onWindows("node", ["server.js"])).toEqual({ file: `${NODE_DIR}\\node.exe`, args: ["server.js"], windowsVerbatimArguments: false });
  });

  it("runs an npx.cmd shim through cmd.exe with quoted arguments", () => {
    const plan = onWindows("npx", ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\me\\My Files"]);
    expect(plan.file).toBe("C:\\Windows\\system32\\cmd.exe");
    expect(plan.windowsVerbatimArguments).toBe(true);
    expect(plan.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    // Spaces in the program path are caret-escaped; each argument is quoted.
    expect(plan.args[3]).toBe(
      '"C:\\Program^ Files\\nodejs\\npx.cmd ^"-y^" ^"@modelcontextprotocol/server-filesystem^" ^"C:\\Users\\me\\My^ Files^""'
    );
  });

  it("double-escapes arguments for shims inside node_modules/.bin", () => {
    const plan = onWindows("C:\\work\\node_modules\\.bin\\my-server.cmd", ["a&b"]);
    expect(plan.args[3]).toContain('^^^"a^^^&b^^^"');
  });

  it("falls back to cmd.exe for a name it cannot find, so cmd.exe reports the error", () => {
    const plan = onWindows("uvx", ["mcp-server-time"]);
    expect(plan.file).toBe("C:\\Windows\\system32\\cmd.exe");
    expect(plan.args[3]).toBe('"uvx ^"mcp-server-time^""');
  });
});

describe("escapeWindowsArgument", () => {
  it("neutralises cmd.exe metacharacters so an argument cannot run a second command", () => {
    expect(escapeWindowsArgument("x & calc", false)).toBe('^"x^ ^&^ calc^"');
    expect(escapeWindowsArgument("%PATH%", false)).toBe('^"^%PATH^%^"');
  });

  it("keeps quotes and trailing backslashes intact for the program receiving them", () => {
    expect(escapeWindowsArgument('say "hi"', false)).toBe('^"say^ \\^"hi\\^"^"');
    expect(escapeWindowsArgument("C:\\dir\\", false)).toBe('^"C:\\dir\\\\^"');
  });

  it("quotes exactly as the regex form it replaced (cross-spawn's), on random input", () => {
    // The old two-regex form, kept here as the reference: it was quadratic on
    // long runs of backslashes, so the module now does the same in one pass.
    const reference = (arg: string): string => arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
    const alphabet = ['\\', '"', "a", " ", "&", "%", "^"];
    let seed = 7;
    const next = (): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    for (let i = 0; i < 2_000; i++) {
      const arg = Array.from({ length: next() % 12 }, () => alphabet[next() % alphabet.length]).join("");
      expect(escapeWindowsArgument(arg, false), JSON.stringify(arg)).toBe(caret(`"${reference(arg)}"`));
    }
  });

  it("quotes 50,000 backslashes in linear time", () => {
    const started = performance.now();
    escapeWindowsArgument(`${"\\".repeat(50_000)}a`, true);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

/** cmd.exe caret escaping, as the module applies it. */
function caret(text: string): string {
  return text.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1");
}
