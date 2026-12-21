import { describe, expect, it } from "vitest";
import { languageFor, stripComments, stripSource } from "./sourceStripper";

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

describe("stripSource", () => {
  it("blanks string literal bodies while keeping quotes, offsets, and line breaks", () => {
    const source = 'const a = "eval(x)";\nconst b = \'sudo rm -rf /\';\neval(y);';
    const { code, codeWithoutStrings } = stripSource(source, "js");
    expect(code).toBe(source);
    expect(codeWithoutStrings).toHaveLength(source.length);
    expect(codeWithoutStrings.split("\n")).toHaveLength(3);
    expect(codeWithoutStrings).not.toContain("eval(x)");
    expect(codeWithoutStrings).not.toContain("sudo");
    expect(codeWithoutStrings.indexOf("eval(y)")).toBe(source.indexOf("eval(y)"));
  });

  it("keeps JS template literal interpolations unblanked while blanking literal text", () => {
    const source = "const s = `eval(fake) ${eval(real)} ${fn({ a: 'eval(nested)' })}`;";
    const { codeWithoutStrings } = stripSource(source, "js");
    expect(codeWithoutStrings).toHaveLength(source.length);
    expect(codeWithoutStrings).not.toContain("eval(fake)");
    expect(codeWithoutStrings).not.toContain("eval(nested)");
    expect(codeWithoutStrings).toContain("eval(real)");
  });

  it("keeps Python f-string expressions unblanked and blanks docstrings and escaped braces", () => {
    const source = '"""\nsudo apt install foo\n"""\nx = f"eval(fake) {{eval(escaped)}} {eval(real)}"\n';
    const { codeWithoutStrings } = stripSource(source, "python");
    expect(codeWithoutStrings).toHaveLength(source.length);
    expect(codeWithoutStrings).not.toContain("sudo");
    expect(codeWithoutStrings).not.toContain("eval(fake)");
    expect(codeWithoutStrings).not.toContain("eval(escaped)");
    expect(codeWithoutStrings).toContain("eval(real)");
  });

  it("handles Go raw backtick strings without backslash escaping", () => {
    const source = 'const s = `C:\\sudo\\`; exec.Command("ls")';
    const { codeWithoutStrings } = stripSource(source, "go");
    expect(codeWithoutStrings).toHaveLength(source.length);
    expect(codeWithoutStrings).not.toContain("sudo");
    expect(codeWithoutStrings).toContain("exec.Command");
  });

  it("survives malformed and unterminated strings/templates without throwing", () => {
    const malformed = 'const x = `unterminated ${{ eval(y) "unclosed';
    const { code, codeWithoutStrings } = stripSource(malformed, "js");
    expect(code).toHaveLength(malformed.length);
    expect(codeWithoutStrings).toHaveLength(malformed.length);
    expect(codeWithoutStrings).toContain("eval(y)");
  });
});
