import { describe, expect, it } from "vitest";
import { looksLikeHardcodedSecret, shannonEntropy } from "./valueEntropy";

describe("looksLikeHardcodedSecret", () => {
  it.each([
    ["env var name (everything)", "GET_ENV_INCLUDE_SECRETS"],
    ["env var name (terraform)", "MCP_REQUIRE_TOKEN"],
    ["env var name (terraform shared secret)", "TF_MCP_SHARED_SECRET"],
    ["snake_case error code (context7)", "invalid_oauth_token"],
    ["HTTP header name (chrome-devtools-mcp)", "X-DevTools-Auth-Token"],
    ["HTTP header name (terraform)", "X-Tf-Mcp-Secret"],
    ["kebab-case dated feature flag (exa-mcp-server)", "dynamic-highlights-2026-08-28"],
    ["kebab-case slug", "oauth-token-validation-error"],
    ["placeholder string", "your_api_key_here_123456"],
    ["replace-with placeholder", "REPLACE_WITH_YOUR_SECRET_KEY"],
    ["file path", "/etc/ssl/private/server_key.pem"],
    ["URL", "https://auth.example.com/oauth/token"],
    ["repeated character", "aaaaaaaaaaaaaaaaaaaa"],
    ["repeated digits", "00000000000000000000"],
    ["low-entropy repeating pattern", "12341234123412341234"],
    ["single-class alpha word", "authenticationsecretkey"],
    ["short string", "Ab12Cd34"],
  ])("rejects non-secret %s", (_label, value) => {
    expect(looksLikeHardcodedSecret(value)).toBe(false);
  });

  it.each([
    ["PostHog key (Figma-Context-MCP)", "phc_" + "w69pYvKwGNLsUHU4TGGpgAiscm8nhjudHgAJzAdzXkJV"],
    ["generic mixed alphanumeric secret", "abcd1234efgh5678ijkl"],
    ["32-char hex API key", "a1b2c3d4e5f60718293a4b5c6d7e8f90"],
    ["UUID secret token", "550e8400-e29b-41d4-a716-446655440000"],
    ["JWT token", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
    ["base64 secret", "9fK2mP7qR4sT8vW1xY3zA5bC6dE0fG=="],
  ])("accepts real secret %s", (_label, value) => {
    expect(looksLikeHardcodedSecret(value)).toBe(true);
  });

  it("computes 0 entropy for empty or constant strings", () => {
    expect(shannonEntropy("")).toBe(0);
    expect(shannonEntropy("aaaa")).toBe(0);
    expect(shannonEntropy("abcd")).toBeCloseTo(2, 5);
  });
});
