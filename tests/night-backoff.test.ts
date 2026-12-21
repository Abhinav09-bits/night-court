import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backoff } from "../src/night.ts";
import { RunLog } from "../src/store.ts";

describe("night backoff", () => {
  it("logs a failure, waits longer each time, and leaves other work running", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-backoff-"));
    try {
      const log = new RunLog(join(root, "log.jsonl"));
      let t = 0;
      const tasks = backoff(log, () => t);
      const boom = async () => {
        throw new Error("HTTP 503");
      };
      expect(await tasks.run("fix:a", boom)).toBe(true);
      expect(await tasks.run("fix:a", boom)).toBe(false); // still waiting
      expect(await tasks.run("fix:b", async () => {})).toBe(true);
      t = 30_000;
      expect(await tasks.run("fix:a", boom)).toBe(true);
      expect(tasks.waitFor("fix:a")).toBe(60_000);
      await tasks.run("trial:c", async () => {
        throw new Error("AI call cap reached (10) for this case");
      });
      expect(tasks.waitFor("trial:c")).toBe(Number.POSITIVE_INFINITY);
      const events = readFileSync(log.path, "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
      expect(events).toEqual(["night.task_failed", "night.task_failed", "night.task_gave_up"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
