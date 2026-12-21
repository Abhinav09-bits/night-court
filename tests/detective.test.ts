import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { conditionsFor, runFileOnce, TIMEZONES } from "../src/detective.ts";

describe("detective", () => {
  it("derives deterministic, varying conditions", () => {
    expect(conditionsFor(1, 2, 3)).toEqual(conditionsFor(1, 2, 3));
    const tzs = new Set(Array.from({ length: 10 }, (_, i) => conditionsFor(0, 0, i).tz));
    expect(tzs.size).toBe(TIMEZONES.length);
  });

  it("records per-test results for a stable file", async () => {
    const rec = await runFileOnce(process.cwd(), "demo-app/tests/stable/pricing.test.ts", 0, conditionsFor(0, 0, 0));
    expect(rec.exitCode).toBe(0);
    expect(rec.tests.length).toBe(5);
    expect(rec.tests.every((t) => t.status === "passed")).toBe(true);
    expect(rec.durationMs).toBeGreaterThan(0);
  });

  it("captures failure messages for a file that fails under a non-UTC timezone", async () => {
    // Its own broken file, not a demo-app bug: the crew fixes those, and this test must not depend on them.
    const root = mkdtempSync(join(tmpdir(), "nc-detective-"));
    try {
      const file = "demo-app/tests/flaky/broken.test.ts";
      mkdirSync(join(root, "demo-app", "tests", "flaky"), { recursive: true });
      copyFileSync("demo-app/vitest.detective.config.ts", join(root, "demo-app", "vitest.detective.config.ts"));
      symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"), "dir");
      writeFileSync(join(root, file), [
        'import { expect, it } from "vitest";',
        'it("reads the local day", () => expect(new Date(Date.UTC(2024, 2, 10, 23, 30)).getDate()).toBe(10));',
        'it("always passes", () => expect(1).toBe(1));',
        ""
      ].join("\n"));
      const rec = await runFileOnce(root, file, 0, { tz: "Pacific/Auckland", seed: 1, delayMs: 0, shuffleSeed: 1 });
      expect(rec.exitCode).not.toBe(0);
      const failed = rec.tests.filter((t) => t.status === "failed");
      expect(failed.map((t) => t.name)).toEqual(["reads the local day"]);
      expect(failed[0]?.message).toBeTruthy();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
