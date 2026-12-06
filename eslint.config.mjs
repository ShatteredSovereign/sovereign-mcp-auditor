// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["out/**", "node_modules/**", "src/mcpProxy.js", "scripts/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Plain CommonJS that ships next to the proxy and runs under node.
    files: ["src/proxySpawn.js", "src/proxyArgs.js", "src/jsonRpcFraming.js", "src/rpcRouter.js"],
    languageOptions: {
      sourceType: "commonjs",
      globals: { require: "readonly", module: "writable", process: "readonly", NodeJS: "readonly", Buffer: "readonly" },
    },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // A catch block must handle the error or say, in a comment, why ignoring it is safe.
      "no-empty": ["error", { allowEmptyCatch: false }],
      complexity: ["error", 20],
      eqeqeq: "error",
    },
  }
);
