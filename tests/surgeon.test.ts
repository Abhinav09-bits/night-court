import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FixStore } from "../src/fix-state.ts";
import { RunLog } from "../src/store.ts";
import { findCostUsd, runSurgeon, TirionUnavailableError, sessionCostUsd, tirionArgs, type TirionRunner } from "../src/surgeon.ts";

const init = { runId: "r", slug: "s", testName: "t", verdict: "app", humanReview: false };

function setup() {
  const root = mkdtempSync(join(tmpdir(), "nc-surgeon-"));
  const store = new FixStore(join(root, "state.json"), init);
  const log = new RunLog(join(root, "log.jsonl"));
  const events = () => readFileSync(log.path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  return { root, store, log, events };
}

describe("surgeon", () => {
  it("uses the documented flags, fail-on-ask and no network flag", () => {
    const a = tirionArgs({ cloneDir: "/c", promptFile: "/p.md", resultFile: "/r.json", timeoutSec: 1200 });
    expect(a).toEqual(expect.arrayContaining(["--format", "result-json", "--timeout", "1200", "--cd", "/c", "--result-file", "/r.json"]));
    expect(a.join(" ")).toContain("--prompt-permission-mode fail-on-ask");
    expect(a.join(" ")).not.toContain("allow-network");
  });

  it("finds cost in a result object", () => {
    expect(findCostUsd({ a: { total_cost_usd: 0.42 } })).toBe(0.42);
    expect(findCostUsd({ a: 1 })).toBeUndefined();
  });

  it("reads the cost from the session metadata when the result file has none", () => {
    const home = mkdtempSync(join(tmpdir(), "nc-home-"));
    try {
      const dir = join(home, "workspaces", "w", "state", "sessions", "sess_1");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "metadata.json"), JSON.stringify({ cost: { estimated_usd_micros: 174108 } }));
      expect(sessionCostUsd({ session_id: "sess_1" }, home)).toBe(0.174108);
      expect(sessionCostUsd({ session_id: "sess_2" }, home)).toBeUndefined();
      expect(sessionCostUsd({ session_id: "../x" }, home)).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("saves nothing when Tirion stays unreachable or cannot start", async () => {
    const { root, store, log } = setup();
    try {
      for (const outcome of [{ exitCode: 75 }, { exitCode: 1, spawnError: "spawn tirion ENOENT" }]) {
        await expect(
          runSurgeon({ store, log, slug: "s", caseDir: root, cloneDir: root, attempt: 1, prompt: "p", runner: async () => outcome, maxConnectionRetries: 1, sleep: async () => {} })
        ).rejects.toThrow(TirionUnavailableError);
      }
      expect(store.has("a1.surgeon")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("waits and retries on exit 75 without counting an attempt, logs handoffs and cost", async () => {
    const { root, store, log, events } = setup();
    try {
      let calls = 0;
      const waits: number[] = [];
      const runner: TirionRunner = async (req) => {
        calls++;
        if (calls <= 2) return { exitCode: 75 };
        writeFileSync(req.resultFile, JSON.stringify({ cost: { usd: 1 }, total_cost_usd: 0.5 }));
        return { exitCode: 0 };
      };
      const { run, cached } = await runSurgeon({
        store, log, slug: "s", caseDir: root, cloneDir: root, attempt: 1, prompt: "fix it", runner, baseWaitMs: 10, sleep: async (ms) => void waits.push(ms)
      });
      expect(cached).toBe(false);
      expect(run).toMatchObject({ exitCode: 0, connectionRetries: 2, costUsd: 0.5 });
      expect(waits).toEqual([10, 20]);
      expect(store.state.attempts).toBe(0); // the loop counts attempts, not connection retries
      const ev = events();
      expect(ev.filter((e) => e["event"] === "handoff").map((e) => `${e["from"]}>${e["to"]}`)).toEqual(["omega>tirion", "tirion>omega"]);
      // after a crash a new store reads the saved attempt: Tirion is not run again
      const again = await runSurgeon({
        store: new FixStore(store.path, init), log, slug: "s", caseDir: root, cloneDir: root, attempt: 1, prompt: "fix it",
        runner: async () => {
          throw new Error("must not run");
        }
      });
      expect(again.cached).toBe(true);
      expect(calls).toBe(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
