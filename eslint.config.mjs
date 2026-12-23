// @ts-check
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // test/fixtures holds deliberately hostile or minimal MCP servers for the tests; they are inputs, not project code.
  { ignores: ["out/**", "node_modules/**", ".vscode-test/**", "test/e2e/artifacts/**", "test/fixtures/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Plain CommonJS that ships as-is and runs under node: the proxy and its helpers.
    files: ["src/**/*.js", "test/e2e/mock-mcp-server.js", "test/e2e/driver/**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: { ...globals.node } },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // Node scripts: packaging and CLI checks, the stress run and the e2e driver.
    files: ["scripts/**/*.mjs", "test/e2e/**/*.mjs"],
    languageOptions: { sourceType: "module", globals: { ...globals.node } },
  },
  {
    // The e2e runner sends some functions to the VS Code window over the DevTools protocol; those run in the page.
    files: ["test/e2e/run.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // The Traffic Inspector page script, which runs in a VS Code webview (a browser).
    files: ["media/**/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser, acquireVsCodeApi: "readonly" } },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
      // A catch block must handle the error or say, in a comment, why ignoring it is safe.
      "no-empty": ["error", { allowEmptyCatch: false }],
      complexity: ["error", 20],
      eqeqeq: "error",
    },
  },
  {
    files: ["src/**/*.{ts,js}"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "max-lines-per-function": ["error", { max: 90, skipBlankLines: true, skipComments: true }],
    },
  }
);
