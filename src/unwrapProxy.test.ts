import { describe, expect, it } from "vitest";
import { backupAlreadyStored, fileNeedsBackup, unwrapProxiedServer } from "./unwrapProxy";

const PROXY = "C:/ext/src/mcpProxy.js";

function layer(name: string, command: string, args: string[]): { command: string; args: string[] } {
  return {
    command: "node",
    args: [PROXY, "--server", name, "--target", command, "--args", JSON.stringify(args), "--ipc", "/tmp/auditor.sock"],
  };
}

function nested(depth: number): { command: string; args: string[] } {
  let command = "npx";
  let args = ["-y", "@example/server"];
  for (let i = 0; i < depth; i++) {
    const next = layer("example", command, args);
    command = next.command;
    args = next.args;
  }
  return { command, args };
}

describe("unwrapProxiedServer", () => {
  it("leaves a plain server as it is", () => {
    const plain = unwrapProxiedServer("npx", ["-y", "@example/server"]);
    expect(plain).toEqual({ command: "npx", args: ["-y", "@example/server"] });
    expect(fileNeedsBackup([{ transport: "stdio", command: "npx", args: ["-y", "@example/server"] }])).toBe(true);
  });

  it("peels one proxy layer", () => {
    const once = nested(1);
    expect(unwrapProxiedServer(once.command, once.args)).toEqual({ command: "npx", args: ["-y", "@example/server"] });
    expect(fileNeedsBackup([{ transport: "stdio", command: once.command, args: once.args }])).toBe(false);
  });

  it("peels seven proxy layers", () => {
    const seven = nested(7);
    expect(unwrapProxiedServer(seven.command, seven.args)).toEqual({ command: "npx", args: ["-y", "@example/server"] });
    expect(fileNeedsBackup([{ transport: "stdio", command: seven.command, args: seven.args }])).toBe(false);
  });

  it("leaves a malformed --args value as it is", () => {
    const broken = {
      command: "node",
      args: [PROXY, "--server", "example", "--target", "npx", "--args", "not-json", "--ipc", "/tmp/auditor.sock"],
    };
    expect(unwrapProxiedServer(broken.command, broken.args)).toEqual(broken);
    expect(fileNeedsBackup([{ transport: "stdio", command: broken.command, args: broken.args }])).toBe(false);
  });

  it("does not store another backup when the newest one already matches the file", () => {
    expect(backupAlreadyStored("{\"mcpServers\":{}}", "{\"mcpServers\":{}}")).toBe(true);
    expect(backupAlreadyStored("now", "before")).toBe(false);
    expect(backupAlreadyStored("now", undefined)).toBe(false);
  });
});
