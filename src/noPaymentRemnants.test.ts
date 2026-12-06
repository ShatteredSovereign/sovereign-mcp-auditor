/**
 * Regression guard: 0.1.1 is free and open source. This fails if licensing,
 * trial, paywall or sales code or wording comes back into the shipped source,
 * the manifest or the README.
 */
import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const BANNED = [
  /gumroad/i,
  /stripe/i,
  /paywall/i,
  /cloudflare/i,
  /license[ -]?key/i,
  /activate-license/,
  /\btrial/i,
  /\bpricing\b/i,
  /\bPro (feature|tier|plan)\b/i,
  /\$\s?\d+\b/,
  /buy-btn/,
];

function shippedFiles(): string[] {
  const src = fs.readdirSync(path.join(ROOT, "src"))
    .filter((name) => /\.(ts|js)$/.test(name) && !/\.test\.ts$/.test(name))
    .map((name) => path.join(ROOT, "src", name));
  return [...src, path.join(ROOT, "package.json"), path.join(ROOT, "README.md")];
}

describe("no licensing or sales code", () => {
  it.each(shippedFiles().map((f) => [path.relative(ROOT, f), f]))("%s is free of payment wording", (_name, file) => {
    const text = fs.readFileSync(file, "utf-8");
    const hits = BANNED.filter((pattern) => pattern.test(text)).map(String);
    expect(hits).toEqual([]);
  });
});
