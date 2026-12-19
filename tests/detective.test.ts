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

  it("captures failure messages for a flaky file under a non-UTC timezone", async () => {
    const c = { tz: "Pacific/Auckland", seed: 1, delayMs: 60, shuffleSeed: 1 };
    const rec = await runFileOnce(process.cwd(), "demo-app/tests/flaky/flaky.test.ts", 0, c);
    expect(rec.exitCode).not.toBe(0);
    const failed = rec.tests.filter((t) => t.status === "failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.some((t) => t.message)).toBe(true);
  });
});
