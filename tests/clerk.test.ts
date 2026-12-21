import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runClerk } from "../src/clerk.ts";
import { FixStore } from "../src/fix-state.ts";
import { RunLog } from "../src/store.ts";
import { fakeModel } from "./fake-model.ts";

const init = { runId: "r", slug: "s", testName: "t", verdict: "app", humanReview: false };

function base(root: string) {
  const trialCaseDir = join(root, "trial", "s");
  mkdirSync(join(trialCaseDir, "calls"), { recursive: true });
  return { trialCaseDir, caseDir: join(root, "fix", "s"), log: new RunLog(join(root, "log.jsonl")), slug: "s" };
}

describe("clerk", () => {
  it("turns the judge reason and issues into short instructions, once", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-clerk-"));
    try {
      const model = fakeModel(() => "Use UTC in invoiceDate. Leave the test alone.");
      const store = new FixStore(join(root, "state.json"), init);
      const o = {
        ...base(root), provider: model, store, attempt: 1, judgeReason: "diff weakens an assertion",
        sonarIssues: [{ key: "k", rule: "ts:S1", severity: "MAJOR", message: "bad thing", file: "demo-app/src/orders.ts", line: 3 }]
      };
      const first = await runClerk(o);
      expect(first).toEqual({ instructions: "Use UTC in invoiceDate. Leave the test alone.", cached: false });
      const sent = JSON.stringify(model.requests);
      expect(sent).toContain("diff weakens an assertion");
      expect(sent).toContain("ts:S1");
      expect(store.state.aiCalls).toBe(1);
      expect((await runClerk({ ...o, store: new FixStore(store.path, init) })).cached).toBe(true);
      expect(model.requests.length).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("retries a stalled model call with growing waits", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-clerk-"));
    try {
      let n = 0;
      const model = fakeModel(() => {
        if (++n < 3) throw new Error("Model stream stalled");
        return "ok then";
      });
      const waits: number[] = [];
      const res = await runClerk({ ...base(root), provider: model, store: new FixStore(join(root, "state.json"), init), attempt: 1, judgeReason: "r", sonarIssues: [], sleep: async (ms) => void waits.push(ms) });
      expect(res.instructions).toBe("ok then");
      expect(waits).toEqual([30_000, 60_000]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("counts the trial's AI calls against the cap", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-clerk-"));
    try {
      const b = base(root);
      for (let i = 0; i < 4; i++) writeFileSync(join(b.trialCaseDir, "calls", `${i}.json`), "{}");
      const model = fakeModel(() => "x");
      await expect(
        runClerk({ ...b, provider: model, store: new FixStore(join(root, "state.json"), init), attempt: 1, judgeReason: "r", sonarIssues: [], maxCalls: 4 })
      ).rejects.toThrow();
      expect(model.requests.length).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
