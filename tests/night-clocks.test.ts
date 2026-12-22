import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bothClocksLimit, startNight } from "../src/night.ts";

const H = 3_600_000;

describe("night --hours", () => {
  it("is reached only when the monotonic and the wall clock both passed it", () => {
    let mono = 0;
    let wall = 1_000_000;
    const done = bothClocksLimit(H, () => mono, () => wall);
    expect(done()).toBe(false);
    mono = H; // monotonic clock stood still while the machine slept? here it is ahead, wall is not
    expect(done()).toBe(false);
    wall += H;
    expect(done()).toBe(true);
    mono = 0; // and the other way round
    expect(done()).toBe(false);
  });

  it("keeps looping past the monotonic limit until the wall clock catches up, then logs both durations and reports", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-clocks-"));
    try {
      let mono = 0;
      let wall = Date.parse("2026-01-01T00:00:00Z");
      let loops = 0;
      let reported = false;
      const meta = await startNight(
        {
          cwd: root, runsRoot: root, provider: () => { throw new Error("no model"); }, fixer: () => { throw new Error("no fixer"); },
          now: () => mono, wallNow: () => wall,
          detective: async () => {
            loops += 1;
            mono += 0.5 * H; // the monotonic clock runs fast: it passes 1 h after 2 loops
            wall += 0.25 * H; // the wall clock needs 4 loops
          },
          sleep: async () => {},
          onFinished: () => { reported = true; }
        },
        { hours: 1, runId: "run-clocks", files: [] }
      );
      expect(meta.status).toBe("done");
      expect(loops).toBe(4);
      expect(reported).toBe(true);
      const events = readFileSync(join(root, "run-clocks", "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
      const fin = events.find((e) => e.event === "night.finished");
      expect(fin).toMatchObject({ monoMs: 2 * H, wallMs: H, monoHours: 2, wallHours: 1 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
