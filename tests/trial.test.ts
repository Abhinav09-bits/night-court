import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_IDS } from "../src/agents.ts";
import { runTrial } from "../src/trial.ts";
import { fakeModel, GOOD_ARGUMENT } from "./fake-model.ts";

const NAME = "intentionally flaky invoice date matches the UTC order date";
const TEST_FILE = "demo-app/tests/flaky/flaky.test.ts";
const APP_FILE = "demo-app/src/orders.ts";
const TEST_LINE = '    expect(invoiceDate(new Date())).toBe("x");';

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "nc-trial-"));
  const dir = join(root, "runs", "run-x", "batches");
  mkdirSync(dir, { recursive: true });
  for (let b = 0; b < 3; b++) {
    const runs = Array.from({ length: 4 }, (_, i) => {
      const fail = i % 2 === 1;
      return {
        index: i, file: TEST_FILE, conditions: { tz: fail ? "Asia/Tokyo" : "UTC", seed: 1, delayMs: 0, shuffleSeed: 1 }, exitCode: fail ? 1 : 0, durationMs: 1,
        tests: [{ name: NAME, status: fail ? "failed" : "passed", durationMs: 1, ...(fail ? { message: "boom" } : {}) }]
      };
    });
    writeFileSync(join(dir, `b${b}.json`), JSON.stringify({ batchId: `b${b}`, runs }));
  }
  mkdirSync(join(root, "demo-app", "tests", "flaky"), { recursive: true });
  mkdirSync(join(root, "demo-app", "src"), { recursive: true });
  writeFileSync(join(root, "demo-app", "ANSWERS.md"), "SECRET");
  writeFileSync(join(root, APP_FILE), "export function invoiceDate(o: Date) {\n  return o.getDate();\n}\n");
  writeFileSync(join(root, TEST_FILE), `import { invoiceDate } from "../../src/orders.ts";\n\ndescribe("intentionally flaky", () => {\n  it("invoice date matches the UTC order date", () => {\n${TEST_LINE}\n  });\n});\n`);
  return root;
}

const replies = (agent: string): string => {
  if (agent === AGENT_IDS.prosecutorOpening) return JSON.stringify(GOOD_ARGUMENT(TEST_FILE, 5, TEST_LINE.trim()));
  if (agent === AGENT_IDS.defenderOpening) return JSON.stringify(GOOD_ARGUMENT(APP_FILE, 2, "return o.getDate();"));
  if (agent === AGENT_IDS.prosecutorRebuttal) return JSON.stringify({ concede: true, reason: "defender is right" });
  return JSON.stringify({ concede: false, reason: "stand by it" });
};

const lines = (p: string): { event: string }[] => readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("trial", () => {
  it("runs end to end with a fake model, logs only to trial/log.jsonl", async () => {
    const root = fixture();
    try {
      const model = fakeModel(replies);
      writeFileSync(join(root, "runs", "run-x", "log.jsonl"), "");
      const out = await runTrial({ cwd: root, runsRoot: join(root, "runs"), runId: "run-x", provider: model, rerun: () => async (c) => c.tz !== "UTC" });
      expect(out[0]?.verdict.verdict).toBe("app");
      expect(model.requests.length).toBe(4);
      expect(readFileSync(join(root, "runs", "run-x", "log.jsonl"), "utf8")).toBe("");
      const ev = lines(join(root, "runs", "run-x", "trial", "log.jsonl")).map((e) => e.event);
      for (const e of ["trial.started", "agent.turn.started", "handoff", "model.call.finished", "verdict", "trial.finished"]) expect(ev).toContain(e);
      expect(JSON.stringify(model.requests)).not.toContain("SECRET");
      const all = lines(join(root, "runs", "run-x", "trial", "log.jsonl")) as { event: string; ts: string }[];
      expect(all[0]?.event).toBe("trial.started");
      expect(ev.indexOf("trial.started")).toBeLessThan(ev.indexOf("agent.turn.started"));
      const seqs = (all as unknown as { seq: number }[]).map((e) => e.seq);
      expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never repeats a finished AI call after a crash", async () => {
    const root = fixture();
    try {
      const opts = { cwd: root, runsRoot: join(root, "runs"), runId: "run-x", rerun: () => async (c: { tz: string }) => c.tz !== "UTC" };
      const crashing = fakeModel((agent, n) => {
        if (n === 3) throw new Error("simulated crash");
        return replies(agent);
      });
      await expect(runTrial({ ...opts, provider: crashing })).rejects.toThrow();
      expect(crashing.requests.length).toBe(3); // two finished, the third died
      const again = fakeModel(replies);
      const out = await runTrial({ ...opts, provider: again });
      expect(again.requests.length).toBe(2); // only the two turns that never finished
      expect(out[0]?.verdict.verdict).toBe("app");
      const third = fakeModel(replies);
      await runTrial({ ...opts, provider: third });
      expect(third.requests.length).toBe(0); // everything is on disk
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("caps AI calls per case", async () => {
    const root = fixture();
    try {
      const model = fakeModel(replies);
      await expect(runTrial({ cwd: root, runsRoot: join(root, "runs"), runId: "run-x", provider: model, maxCalls: 2, rerun: () => async () => true })).rejects.toThrow();
      expect(model.requests.length).toBe(2);
      expect(existsSync(join(root, "runs", "run-x", "trial", "log.jsonl"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
