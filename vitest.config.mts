import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The real module exists only inside VS Code; tests get a small recording fake.
    alias: { vscode: fileURLToPath(new URL("./src/testVscode.ts", import.meta.url)) },
  },
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        "src/testSupport.ts",
        "src/testVscode.ts",
        "src/integrationHarness.ts",
        "src/extension.ts",
        "src/extensionCommands.ts",
        "src/extensionAudit.ts",
        "src/extensionIntegrity.ts",
        "src/monitorController.ts",
        "src/auditorPanel.ts",
        "src/scanWorker.ts",
      ],
      thresholds: {
        statements: 82,
        branches: 80,
        functions: 78,
        lines: 84,
      },
    },
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: ["out/**", "node_modules/**"],
  },
});
