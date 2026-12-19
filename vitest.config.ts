import { defineConfig } from "vitest/config";

// Main CI suite: Night Court's own tests plus the demo app's deterministic tests.
// Intentionally flaky demo tests live in demo-app/tests/flaky and are excluded here.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "demo-app/tests/stable/**/*.test.ts"],
    exclude: ["**/node_modules/**", "demo-app/tests/flaky/**"],
    testTimeout: 60_000
  }
});
