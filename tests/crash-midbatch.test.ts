import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface Entry {
  event: string;
  batchId?: string;
}

function readLog(path: string): Entry[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Entry);
}

const count = (entries: Entry[], event: string, id: string): number => entries.filter((e) => e.event === event && e.batchId === id).length;

describe("crash in the middle of a batch", () => {
  it("restarts the interrupted batch once and never repeats finished batches", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-midbatch-"));
    const runId = "run-midbatch-test";
    const log = join(root, runId, "log.jsonl");
    const files = "demo-app/tests/stable/pricing.test.ts,demo-app/tests/stable/orders.test.ts,demo-app/tests/flaky/flaky.test.ts";
    try {
      const child = spawn(process.execPath, ["src/cli.ts", "court", "--hours", "0.0001", "--runs-dir", root, "--run-id", runId, "--files", files], {
        cwd: process.cwd(),
        stdio: "ignore"
      });
      const exited = new Promise<void>((r) => child.on("exit", () => r()));
      // Wait until one batch has completed AND a later batch has started but not completed: that is mid-batch.
      const deadline = Date.now() + 60_000;
      let inFlight: string | undefined;
      while (!inFlight && Date.now() < deadline) {
        const entries = readLog(log);
        const done = new Set(entries.filter((e) => e.event === "batch.completed").map((e) => e.batchId));
        if (done.size >= 1) inFlight = entries.find((e) => e.event === "batch.started" && e.batchId && !done.has(e.batchId))?.batchId;
        if (!inFlight) await new Promise((r) => setTimeout(r, 10));
      }
      child.kill("SIGKILL");
      await exited;
      expect(inFlight).toBeDefined();

      const before = readLog(log);
      const finishedBefore = before.filter((e) => e.event === "batch.completed").map((e) => e.batchId as string);
      expect(count(before, "batch.completed", inFlight as string)).toBe(0); // really killed mid-batch
      expect(finishedBefore.length).toBeGreaterThanOrEqual(1);
      expect(finishedBefore.length).toBeLessThan(3);

      const resumed = spawnSync(process.execPath, ["src/cli.ts", "resume", "--runs-dir", root, "--run-id", runId], { cwd: process.cwd(), encoding: "utf8" });
      expect(resumed.status).toBe(0);

      const after = readLog(log);
      expect(count(after, "batch.started", inFlight as string)).toBe(2); // killed once, restarted once
      expect(count(after, "batch.completed", inFlight as string)).toBe(1);
      for (const id of finishedBefore) {
        expect(count(after, "batch.started", id)).toBe(1);
        expect(count(after, "batch.completed", id)).toBe(1);
      }
      const completed = after.filter((e) => e.event === "batch.completed").map((e) => e.batchId);
      expect(new Set(completed).size).toBe(completed.length);
      expect(completed.length).toBe(3);
      expect(after.some((e) => e.event === "run.finished")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
