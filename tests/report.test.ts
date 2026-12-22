import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildReport, writeReport } from "../src/report.ts";

const w = (path: string, data: unknown) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
};

function fakeRun(root: string, withTrouble: boolean): string {
  const id = "run-fake";
  const dir = join(root, id);
  w(join(dir, "meta.json"), { runId: id, kind: "night", startedAt: "2026-01-01T00:00:00.000Z", deadlineAt: "2026-01-01T02:00:00.000Z", hours: 2, round: 2, status: "done", model: "m" });
  const ev: object[] = [
    { event: "night.started", ts: "2026-01-01T00:00:00.000Z" },
    { event: "round.finished", ts: "2026-01-01T00:10:00.000Z" },
    { event: "batch.completed", batchId: "b1", ts: "2026-01-01T00:10:00.000Z" },
    { event: "batch.completed", batchId: "b1", ts: "2026-01-01T00:20:00.000Z" },
    { event: "round.finished", ts: "2026-01-01T01:20:00.000Z" },
    { event: "night.finished", ts: "2026-01-01T02:00:00.000Z" }
  ];
  if (withTrouble) ev.splice(2, 0,
    { event: "model.call.failed", error: "HTTP 429 quota", ts: "2026-01-01T00:05:00.000Z" },
    { event: "attempt.failed", case: "c1", attempt: 1, reason: "Tirion exited with code 1", ts: "2026-01-01T00:06:00.000Z" });
  w(join(dir, "log.jsonl"), ev.map((e) => JSON.stringify(e)).join("\n") + "\n");
  w(join(dir, "batches", "b1.json"), { batchId: "b1", runs: [
    { index: 0, conditions: { tz: "UTC", delayMs: 0 }, exitCode: 0, tests: [{ name: "t", status: "passed" }] },
    { index: 1, conditions: { tz: "Asia/Tokyo", delayMs: 5 }, exitCode: 1, tests: [{ name: "t", status: "failed" }] }
  ] });
  w(join(dir, "trial", "cases", "c1.json"), {});
  w(join(dir, "trial", "c1", "result.json"), { testName: "case one", slug: "c1", verdict: { verdict: "test", reason: "reruns confirmed" } });
  w(join(dir, "trial", "cases", "c2.json"), {});
  w(join(dir, "trial", "c2", "result.json"), { testName: "case two", slug: "c2", verdict: { verdict: "needs human", reason: "cause not confirmed" } });
  w(join(dir, "fix", "c1", "state.json"), {
    runId: id, slug: "c1", testName: "case one", verdict: "test", humanReview: false, status: "awaiting human merge", statusReason: "PR #7 passed", attempts: 1, aiCalls: 0, updatedAt: "x",
    steps: { "a1.surgeon": { attempt: 1, exitCode: 0, durationMs: 120000 }, "a1.judge": { passed: true, reasons: [], reruns: { runs: 20, passes: 20 } }, "a1.pr": { number: 7, url: "https://example.test/pull/7" }, "a1.sonar": { status: "OK", issues: [] } }
  });
  return id;
}

describe("morning report", () => {
  it("reports only what the run files hold", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-report-"));
    try {
      const id = fakeRun(root, true);
      const file = writeReport(root, id);
      expect(file).toBe(join(root, id, "morning-report.md"));
      const text = readFileSync(file, "utf8");
      expect(text).toContain("THE NIGHT COURT TIMES");
      expect(text).toContain("1 FIX READY, WAITING FOR A HUMAN TO MERGE — 1 JURY HUNG");
      expect(text).toContain("Open pull request #7: https://example.test/pull/7");
      expect(text).toContain('Hung jury / needs human: "case two"');
      expect(text).toContain("Rounds: 2");
      expect(text).toContain("Test runs: 2");
      expect(text).toContain("Duplicate batches: 1");
      expect(text).toContain("Longest gap between log events: 1 h 0 min");
      expect(text).toContain("**case one** — test: reruns confirmed");
      expect(text).toContain("Judge: passed (20/20 reruns)");
      expect(text).toContain("Failed attempt 1 on c1: Tirion exited with code 1");
      expect(text).toContain("Failed AI call: 1×");
      expect(text).toContain("Quota / rate limit errors among failed AI calls: 1");
      expect(text).not.toMatch(/WHAT WENT WRONG\s+- Nothing/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("says nothing went wrong only when the log shows nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-report-"));
    try {
      const id = fakeRun(root, false);
      expect(buildReport(root, id)).toMatch(/WHAT WENT WRONG\n\n- Nothing:/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
