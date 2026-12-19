import { defineConfig } from "vitest/config";

// Used only by the Night Court detective: every demo-app test file, stable and flaky.
// Not part of the main CI suite.
export default defineConfig({
  test: {
    include: ["demo-app/tests/**/*.test.ts"],
    testTimeout: 20_000
  }
});
