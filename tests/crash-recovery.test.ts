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

describe("crash recovery", () => {
  it("kills mid-run, resumes, and never repeats a completed batch", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-crash-"));
    const runId = "run-crash-test";
    const log = join(root, runId, "log.jsonl");
    const files = "demo-app/tests/stable/pricing.test.ts,demo-app/tests/stable/orders.test.ts,demo-app/tests/flaky/flaky.test.ts";
    try {
      const child = spawn(process.execPath, ["src/cli.ts", "court", "--hours", "0.0001", "--runs-dir", root, "--run-id", runId, "--files", files], {
        cwd: process.cwd(),
        stdio: "ignore"
      });
      const exited = new Promise<void>((r) => child.on("exit", () => r()));
      // Kill as soon as the first batch is logged completed (real log, polled).
      const deadline = Date.now() + 40_000;
      while (!readLog(log).some((e) => e.event === "batch.completed") && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      child.kill("SIGKILL");
      await exited;
      const completedBeforeKill = readLog(log).filter((e) => e.event === "batch.completed").map((e) => e.batchId);
      expect(completedBeforeKill.length).toBeGreaterThanOrEqual(1);
      expect(completedBeforeKill.length).toBeLessThan(3);

      const resumed = spawnSync(process.execPath, ["src/cli.ts", "resume", "--runs-dir", root, "--run-id", runId], { cwd: process.cwd(), encoding: "utf8" });
      expect(resumed.status).toBe(0);

      const entries = readLog(log);
      const completed = entries.filter((e) => e.event === "batch.completed").map((e) => e.batchId);
      expect(new Set(completed).size).toBe(completed.length); // no batch completed twice
      expect(completed.length).toBe(3);
      for (const id of completedBeforeKill) {
        expect(entries.filter((e) => e.event === "batch.started" && e.batchId === id).length).toBe(1); // not re-run
      }
      expect(entries.some((e) => e.event === "run.resumed")).toBe(true);
      expect(entries.some((e) => e.event === "run.finished")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
