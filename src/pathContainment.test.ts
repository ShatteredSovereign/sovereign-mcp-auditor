import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { staysInside } from "./pathContainment";
import { makeTempDir, removeDir } from "./testSupport";

let dir: string;
beforeEach(() => {
  dir = makeTempDir("containment");
});
afterEach(() => removeDir(dir));

describe("staysInside", () => {
  it("accepts the folder itself and paths below it, existing or not", () => {
    expect(staysInside(dir, dir)).toBe(true);
    expect(staysInside(path.join(dir, "a", "b.json"), dir)).toBe(true);
    expect(staysInside(path.join(dir, "..foo"), dir)).toBe(true);
  });

  it("rejects .. escapes and siblings that share a prefix", () => {
    expect(staysInside(path.join(dir, "..", "x"), dir)).toBe(false);
    expect(staysInside(`${dir}-other${path.sep}x`, dir)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("follows links in the target and in the folder", () => {
    const outside = path.join(dir, "outside");
    const ws = path.join(dir, "ws");
    fs.mkdirSync(outside);
    fs.mkdirSync(ws);
    fs.symlinkSync(outside, path.join(ws, "escape"));
    expect(staysInside(path.join(ws, "escape", "f.js"), ws)).toBe(false);
    const wsLink = path.join(dir, "ws-link");
    fs.symlinkSync(ws, wsLink);
    expect(staysInside(path.join(ws, "f.js"), wsLink)).toBe(true);
  });
});
