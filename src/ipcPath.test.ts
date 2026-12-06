import * as path from "path";
import { describe, expect, it } from "vitest";
import { ipcPathFor, isNamedPipe } from "./ipcPath";

describe("ipcPathFor", () => {
  it("uses a named pipe on Windows", () => {
    const p = ipcPathFor({ platform: "win32", pid: 42, tmpdir: "C:\\Temp", suffix: "ab12" });
    expect(p).toBe("\\\\.\\pipe\\sovereign-mcp-auditor-42-ab12");
    expect(isNamedPipe(p)).toBe(true);
  });

  it("uses a short Unix socket in the temp directory elsewhere", () => {
    const p = ipcPathFor({ platform: "darwin", pid: 42, tmpdir: "/var/folders/xy/T", suffix: "ab12" });
    expect(p).toBe(path.join("/var/folders/xy/T", "sovereign-mcp-auditor-42-ab12.sock"));
    expect(isNamedPipe(p)).toBe(false);
    expect(Buffer.byteLength(p)).toBeLessThan(104);
  });

  it("gives each call a different path, so two windows never share one", () => {
    const a = ipcPathFor({ platform: "linux", pid: 1, tmpdir: "/tmp" });
    const b = ipcPathFor({ platform: "linux", pid: 1, tmpdir: "/tmp" });
    expect(a).not.toBe(b);
  });
});
