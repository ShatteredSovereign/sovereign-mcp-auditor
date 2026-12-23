import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { scanText } from "./staticAnalyzer";
import type { SourceLanguage } from "./sourceStripper";

interface ManifestCase {
  id: string;
  category: "happy" | "edge" | "hostile";
  description: string;
  input: string;
  expected: string;
}

interface Manifest {
  conformanceVersion: string;
  suite: string;
  cases: ManifestCase[];
}

interface ScanTextCaseInput {
  operation: "scan_text";
  language: SourceLanguage;
  file: string;
  lineParts: string[][];
}

const CONFORMANCE_DIR = path.resolve(__dirname, "..", "conformance");
const manifest = JSON.parse(
  fs.readFileSync(path.join(CONFORMANCE_DIR, "manifest.json"), "utf8"),
) as Manifest;

function canonicalize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("JSON conformance suite", () => {
  it("loads a valid v1.0 manifest with all categories covered", () => {
    expect(manifest.conformanceVersion).toBe("1.0");
    expect(manifest.suite).toBe("sovereign-mcp-auditor");
    const categories = new Set(manifest.cases.map((c) => c.category));
    expect(categories.has("happy")).toBe(true);
    expect(categories.has("edge")).toBe(true);
    expect(categories.has("hostile")).toBe(true);
  });

  for (const entry of manifest.cases) {
    it(`[${entry.category}] ${entry.id}: ${entry.description}`, () => {
      const input = JSON.parse(
        fs.readFileSync(path.join(CONFORMANCE_DIR, entry.input), "utf8"),
      ) as ScanTextCaseInput;
      const expected = JSON.parse(
        fs.readFileSync(path.join(CONFORMANCE_DIR, entry.expected), "utf8"),
      ) as unknown;

      const text = input.lineParts.map((parts) => parts.join("")).join("\n");
      const findings = scanText(text, input.language, input.file);
      expect(canonicalize({ findings })).toEqual(expected);
    });
  }
});
