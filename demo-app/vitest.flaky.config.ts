import { defineConfig } from "vitest/config";

// Intentionally flaky tests. Never part of the main CI suite.
export default defineConfig({
  test: {
    include: ["demo-app/tests/flaky/**/*.test.ts"],
    testTimeout: 20_000
  }
});
