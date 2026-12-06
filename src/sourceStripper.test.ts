import { describe, expect, it } from "vitest";
import { languageFor, stripComments } from "./sourceStripper";

describe("stripComments", () => {
  it("blanks JS line and block comments but keeps strings, offsets and line breaks", () => {
    const source = 'const a = "// not a comment"; // see https://example.com\n/* exec(\n */ fetch(url);';
    const stripped = stripComments(source, "js");
    expect(stripped).toHaveLength(source.length);
    expect(stripped.split("\n")).toHaveLength(3);
    expect(stripped).toContain('"// not a comment"');
    expect(stripped).not.toContain("example.com");
    expect(stripped).not.toContain("exec(");
    expect(stripped.indexOf("fetch(url)")).toBe(source.indexOf("fetch(url)"));
  });

  it("keeps template literals across lines", () => {
    expect(stripComments("const q = `a\n// b`;", "js")).toBe("const q = `a\n// b`;");
  });

  it("blanks Python # comments but not # inside strings or docstrings", () => {
    const source = 'x = "#1"  # os.system("rm")\n"""\n# heading in a docstring\n"""';
    const stripped = stripComments(source, "python");
    expect(stripped).toContain('"#1"');
    expect(stripped).not.toContain("os.system");
    expect(stripped).toContain("# heading in a docstring");
  });

  it("does not treat a Rust lifetime as a string", () => {
    const stripped = stripComments("fn f<'a>(x: &'a str) {} // Command::new(", "rust");
    expect(stripped).not.toContain("Command::new");
  });

  it("maps file extensions to languages", () => {
    expect(languageFor(".MJS")).toBe("js");
    expect(languageFor(".py")).toBe("python");
    expect(languageFor(".md")).toBeUndefined();
  });
});
