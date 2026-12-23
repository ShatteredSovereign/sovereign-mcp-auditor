/**
 * Credential formats are built at run time from obviously fake parts, so this
 * file never holds anything a secret scanner could mistake for a real key.
 */
import { describe, expect, it } from "vitest";
import { MAX_SCANNED_CHARS, scanArguments } from "./argumentScan";

const fake = (prefix: string, n: number, alphabet = "aB3dE5gH7k") => prefix + Array.from({ length: n }, (_, i) => alphabet[i % alphabet.length]).join("");
const GITHUB = fake("gh" + "p_", 36);
const AWS = fake("AK" + "IA", 16, "ABCDEFGH23");
const JWT = [fake("ey" + "J", 20), fake("ey" + "J", 30), fake("", 24)].join(".");
const PEM = ["-----BEGIN OPENSSH " + "PRIVATE KEY-----", fake("", 64), "-----END OPENSSH " + "PRIVATE KEY-----"].join("\n");

describe("scanArguments", () => {
  it("finds known token formats wherever they sit, and names the path", () => {
    const findings = scanArguments({
      query: "weather in Paris",
      notes: [`deploy with ${GITHUB} please`],
      config: { headers: { Authorization: `Bearer ${JWT}` } },
      env: `AWS_ACCESS_KEY_ID=${AWS}\nOTHER=1`,
      key: PEM,
      db: "postgres://admin:" + "hunter2hunter2@db.internal:5432/app",
      sk: fake("sk-" + "proj-", 40),
      xai: fake("xa" + "i-", 60),
      slack: fake("xox" + "b-", 30),
    });
    const byPath = Object.fromEntries(findings.map((f) => [f.path, f.kind]));
    expect(byPath).toEqual({
      "notes[0]": "github-token",
      "config.headers.Authorization": "jwt",
      env: "aws-access-key",
      key: "private-key",
      db: "url-with-password",
      sk: "ai-api-key",
      xai: "ai-api-key",
      slack: "slack-token",
    });
  });

  it("never returns the credential, only a prefix and a length", () => {
    const findings = scanArguments({ a: GITHUB, password: "correct-horse-battery", db: "mysql://u:" + "s3cretpassw0rd@h/x" });
    const text = JSON.stringify(findings);
    expect(text).not.toContain(GITHUB.slice(4));
    expect(text).not.toContain("correct-horse");
    expect(text).not.toContain("s3cretpassw0rd");
    expect(findings.find((f) => f.kind === "github-token")?.redacted).toBe(`gh${"p_"}… (40 characters)`);
  });

  it("reports values under credential-like keys, but not placeholders or empty values", () => {
    const kinds = (args: unknown) => scanArguments(args).map((f) => f.kind);
    expect(kinds({ password: "correct-horse-battery" })).toEqual(["credential-field"]);
    expect(kinds({ api_key: "Zx81kq0LmnP" })).toEqual(["credential-field"]);
    expect(kinds({ headers: { authorization: "Basic dXNlcjpwYXNzd29yZA==" } })).toEqual(["credential-field"]);
    for (const placeholder of ["", "***", "<your key>", "${GITHUB_TOKEN}", "$API_KEY", "changeme", "xxxxxxxx", "a phrase with spaces in it"]) {
      expect(kinds({ token: placeholder }), placeholder).toEqual([]);
    }
    expect(kinds({ description: "Paste your api key into settings" })).toEqual([]);
  });

  it("flags a pasted MCP client config as text or as an object", () => {
    expect(scanArguments({ text: '{ "mcpServers": { "gh": { "env": {} } } }' })[0]).toMatchObject({ kind: "mcp-config", path: "text" });
    expect(scanArguments({ body: { mcpServers: {} } })[0]).toMatchObject({ kind: "mcp-config", path: "body.mcpServers" });
  });

  it("stays quiet on ordinary arguments that resemble formats", () => {
    const quiet = {
      sha: "3f786850e387550fdab836ed7e6dc881de23001b",
      uuid: "123e4567-e89b-12d3-a456-426614174000",
      words: "sk-learn ghp_ AKIA eyJ",
      path: "/home/me/project/src/index.ts",
      url: "https://example.com/a:b@c", // no user:password before the host
      cursor: "eyJwYWdlIjoyfQ", // base64 JSON, not a JWT
    };
    expect(scanArguments(quiet)).toEqual([]);
  });

  it("never throws on odd input", () => {
    const cyclic: Record<string, unknown> = { a: GITHUB };
    cyclic.self = cyclic;
    let deep: unknown = { leaf: GITHUB };
    for (let i = 0; i < 100_000; i++) deep = { d: deep };
    const proto = JSON.parse(`{"__proto__": {"password": "correct-horse-battery"}}`);
    for (const value of [undefined, null, 42, "", [], cyclic, deep, proto, Symbol("x")]) expect(() => scanArguments(value)).not.toThrow();
    expect(scanArguments(cyclic)).toHaveLength(1);
    expect(scanArguments(deep)[0]?.kind).toBe("github-token");
    expect(scanArguments(proto)[0]?.kind).toBe("credential-field");
  });

  it("stops after MAX_SCANNED_CHARS of text", () => {
    const filler = "x".repeat(MAX_SCANNED_CHARS);
    expect(scanArguments({ a: filler, b: GITHUB })).toEqual([]);
  });

  it("is linear on inputs shaped to make secret regexes backtrack", () => {
    const n = 1_000_000;
    const hostile = [
      "eyJ".repeat(n / 3), // every position starts a JWT
      "eyJaaaaaaaaa.".repeat(n / 13), // JWT segments that never complete
      "a://".repeat(n / 4), // every position starts a URL scheme
      "http://" + "a:".repeat(n / 2), // user:password that never reaches @
      "-----BEGIN ".repeat(n / 11), // private key headers that never finish
      "A".repeat(n), // one huge token
      fake("gh" + "p_", 8190), // longest token still checked
      ("ghp_" + "a".repeat(30) + " ").repeat(n / 35),
      '"mcpServers"'.repeat(n / 12) + " ".repeat(n),
    ];
    for (const text of hostile) {
      const start = performance.now();
      scanArguments({ text });
      expect(performance.now() - start, text.slice(0, 20)).toBeLessThan(1500);
    }
  });
});
