import { describe, expect, it } from "vitest";
import { commandName, pickSourcePath } from "./sourcePath";

const ws = { workspaceRoot: "/w", platform: "linux" as const };

describe("pickSourcePath", () => {
  it("picks the script, not the last argument", () => {
    expect(pickSourcePath("node", ["server.js", "--port", "3000"], ws)).toEqual({ kind: "path", path: "/w/server.js" });
    expect(pickSourcePath("node", ["--max-old-space-size=4096", "-r", "dotenv/config", "dist/index.js", "x"], ws)).toEqual({ kind: "path", path: "/w/dist/index.js" });
  });

  it("resolves against the entry's cwd and substitutes ${workspaceFolder}", () => {
    expect(pickSourcePath("python3", ["-u", "main.py"], { ...ws, cwd: "${workspaceFolder}/tools" })).toEqual({ kind: "path", path: "/w/tools/main.py" });
    expect(pickSourcePath("node", ["${workspaceFolder}/s.js"], ws)).toEqual({ kind: "path", path: "/w/s.js" });
    expect(pickSourcePath("node", ["/abs/s.js"], ws)).toEqual({ kind: "path", path: "/abs/s.js" });
  });

  it("does not guess for packages, modules, inline code or containers", () => {
    for (const [command, args, reason] of [
      ["npx", ["-y", "@scope/server", "/data"], /npm registry/],
      ["uvx", ["mcp-server-git"], /PyPI/],
      ["python", ["-m", "mcp_server_time"], /installed module "mcp_server_time"/],
      ["node", ["-e", "require('x')"], /inline/],
      ["docker", ["run", "-i", "image"], /container/],
      ["pnpm", ["dlx", "server"], /pnpm dlx/],
      ["my-server", [], /program, not a script/],
    ] as const) {
      const pick = pickSourcePath(command, [...args], ws);
      expect(pick.kind).toBe("none");
      if (pick.kind === "none") expect(pick.reason).toMatch(reason);
    }
  });

  it("handles deno and bun subcommands", () => {
    expect(pickSourcePath("deno", ["run", "--allow-net", "--config", "deno.json", "main.ts"], ws)).toEqual({ kind: "path", path: "/w/main.ts" });
    expect(pickSourcePath("bun", ["run", "index.ts"], ws)).toEqual({ kind: "path", path: "/w/index.ts" });
  });

  it("treats a script path as the command itself", () => {
    expect(pickSourcePath("./server.py", [], ws)).toEqual({ kind: "path", path: "/w/server.py" });
  });

  it("uses Windows paths and names on Windows", () => {
    expect(commandName("C:\\Program Files\\nodejs\\Node.EXE")).toBe("node");
    expect(pickSourcePath("C:\\Program Files\\nodejs\\node.exe", ["src\\index.js"], { workspaceRoot: "D:\\w", platform: "win32" })).toEqual({ kind: "path", path: "D:\\w\\src\\index.js" });
    expect(pickSourcePath("npx.cmd", ["server"], { platform: "win32" }).kind).toBe("none");
  });
});
