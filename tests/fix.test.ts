import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FlakyCase } from "../src/case.ts";
import { runFix } from "../src/fix.ts";
import { FixStore, fixPaths } from "../src/fix-state.ts";

const SLUG = "invoice-date";

function fixture(verdict: string, humanReview = false): { root: string; runsRoot: string } {
  const root = mkdtempSync(join(tmpdir(), "nc-fix-"));
  const runsRoot = join(root, "runs");
  const trial = join(runsRoot, "run-x", "trial");
  mkdirSync(join(trial, "cases"), { recursive: true });
  mkdirSync(join(trial, SLUG), { recursive: true });
  const c = { runId: "run-x", testName: "invoice date", slug: SLUG, file: "t.test.ts" } as unknown as FlakyCase;
  writeFileSync(join(trial, "cases", `${SLUG}.json`), JSON.stringify(c));
  writeFileSync(join(trial, SLUG, "result.json"), JSON.stringify({ testName: "invoice date", slug: SLUG, verdict: { verdict, reason: "r", humanReview } }));
  return { root, runsRoot };
}

const lines = (p: string): { event: string; seq: number }[] => readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("fix state", () => {
  it("runs a step once and remembers it after a restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-fixstate-"));
    try {
      const path = join(root, "state.json");
      const init = { runId: "r", slug: "s", testName: "t", verdict: "app", humanReview: false };
      let calls = 0;
      const a = new FixStore(path, init);
      await a.once("a1.surgeon", async () => ++calls);
      const b = new FixStore(path, init); // a new process reads the saved file
      const again = await b.once("a1.surgeon", async () => ++calls);
      expect(again).toEqual({ value: 1, cached: true });
      expect(calls).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("hung jury keeps human review on, even from an older saved state", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-fixstate-"));
    try {
      const path = join(root, "state.json");
      const init = { runId: "r", slug: "s", testName: "t", verdict: "hung jury", humanReview: true };
      new FixStore(path, { ...init, humanReview: false }).save();
      expect(new FixStore(path, init).state.humanReview).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("runFix", () => {
  it("sends a confirmed verdict to the runner and logs it", async () => {
    const { root, runsRoot } = fixture("hung jury", true);
    try {
      const seen: string[] = [];
      await runFix({ cwd: root, runsRoot, runId: "run-x" }, async (ctx) => {
        seen.push(`${ctx.flakyCase.slug}:${ctx.store.state.humanReview}`);
        ctx.store.setStatus("awaiting human merge", "hung jury");
      });
      expect(seen).toEqual([`${SLUG}:true`]);
      const ev = lines(fixPaths(runsRoot, "run-x").log);
      expect(ev.map((e) => e.event)).toEqual(["fix.started", "case.started", "case.finished", "fix.finished"]);
      expect(ev.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
      // a second npm run fix never works a finished case again
      await runFix({ cwd: root, runsRoot, runId: "run-x" }, async () => {
        throw new Error("must not run");
      });
      expect(lines(fixPaths(runsRoot, "run-x").log).map((e) => e.event)).toContain("case.already_finished");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never fixes a needs-human verdict", async () => {
    const { root, runsRoot } = fixture("needs human", true);
    try {
      const res = await runFix({ cwd: root, runsRoot, runId: "run-x" }, async () => {
        throw new Error("must not run");
      });
      expect(res[0]?.status).toBe("needs human");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
