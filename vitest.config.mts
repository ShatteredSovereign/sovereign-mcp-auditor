import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The real module exists only inside VS Code; tests get a small recording fake.
    alias: { vscode: fileURLToPath(new URL("./src/testVscode.ts", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: ["out/**", "node_modules/**"],
  },
});
