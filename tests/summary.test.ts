import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSummary, writeSummary } from "../src/summary.ts";

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "nc-summary-"));
  const dir = join(root, "run-x");
  mkdirSync(join(dir, "batches"), { recursive: true });
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ runId: "run-x", startedAt: "2026-01-01T00:00:00.000Z", hours: 1 }));
  const ev = (ts: string, event: string, batchId?: string) => JSON.stringify({ ts, event, ...(batchId ? { batchId } : {}) });
  writeFileSync(
    join(dir, "log.jsonl"),
    [
      ev("2026-01-01T00:00:00.000Z", "run.started"),
      ev("2026-01-01T00:00:10.000Z", "batch.completed", "b0"),
      ev("2026-01-01T00:10:10.000Z", "batch.completed", "b1"),
      ev("2026-01-01T00:10:20.000Z", "batch.completed", "b1"),
      ev("2026-01-01T01:00:00.000Z", "run.finished")
    ].join("\n") + "\n"
  );
  const run = (tz: string, delayMs: number, exitCode: number, st: "passed" | "failed") => ({
    index: 0, file: "f", conditions: { tz, seed: 1, delayMs, shuffleSeed: 1 }, exitCode, durationMs: 1, tests: [{ name: "t1", status: st, durationMs: 1 }]
  });
  writeFileSync(join(dir, "batches", "b0.json"), JSON.stringify({ batchId: "b0", runs: [run("UTC", 0, 0, "passed"), run("Asia/Tokyo", 60, 1, "failed")] }));
  writeFileSync(join(dir, "batches", "b1.json"), JSON.stringify({ batchId: "b1", runs: [run("Asia/Tokyo", 60, 1, "failed")] }));
  writeFileSync(join(dir, "batches", "bad.json"), "{torn");
  return root;
}

describe("summary", () => {
  it("builds counts from the real files", () => {
    const root = fixture();
    try {
      const s = buildSummary(root, "run-x");
      expect(s.start).toBe("2026-01-01T00:00:00.000Z");
      expect(s.end).toBe("2026-01-01T01:00:00.000Z");
      expect(s.actualHours).toBe(1);
      expect(s.longestGapMs).toBe(49 * 60_000 + 40_000);
      expect(s.batchFiles).toBe(3);
      expect(s.invalidBatchFiles).toEqual(["bad.json"]);
      expect(s.uniqueBatchesCompleted).toBe(2);
      expect(s.duplicateBatches).toEqual([{ batchId: "b1", completions: 2 }]);
      expect(s.totalRuns).toBe(3);
      expect(s.failuresByTest["t1"]).toEqual({ runs: 3, failures: 2 });
      expect(s.failuresByCondition.tz["Asia/Tokyo"]).toEqual({ runs: 2, failures: 2 });
      expect(s.failuresByCondition.delayMs["0"]).toEqual({ runs: 1, failures: 0 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes summary.json and touches nothing else", () => {
    const root = fixture();
    try {
      const before = readFileSync(join(root, "run-x", "log.jsonl"), "utf8");
      writeSummary(root, "run-x");
      expect(JSON.parse(readFileSync(join(root, "run-x", "summary.json"), "utf8")).runId).toBe("run-x");
      expect(readFileSync(join(root, "run-x", "log.jsonl"), "utf8")).toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
