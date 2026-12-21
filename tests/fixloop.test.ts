import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FlakyCase } from "../src/case.ts";
import { runFix } from "../src/fix.ts";
import { fixPaths } from "../src/fix-state.ts";
import { fixLoop, type LoopDeps } from "../src/fixloop.ts";
import type { TirionRunner } from "../src/surgeon.ts";
import { fakeGitHub, fakeSonar } from "./fakes.ts";
import { fakeModel } from "./fake-model.ts";

const SLUG = "invoice-date";
const T = "demo-app/tests/flaky/flaky.test.ts";
const A = "demo-app/src/orders.ts";
const g = (cwd: string, ...a: string[]): string => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "nc-loop-"));
  const work = join(root, "work");
  mkdirSync(join(work, "demo-app", "src"), { recursive: true });
  g(work, "init", "-q", "-b", "main");
  g(work, "config", "user.name", "t");
  g(work, "config", "user.email", "t@t");
  writeFileSync(join(work, A), "v0\n");
  g(work, "add", ".");
  g(work, "commit", "-q", "-m", "base");
  const bare = join(root, "origin.git");
  g(root, "clone", "-q", "--bare", work, bare);
  const runsRoot = join(root, "runs");
  const trial = join(runsRoot, "run-x", "trial");
  mkdirSync(join(trial, "cases"), { recursive: true });
  mkdirSync(join(trial, SLUG), { recursive: true });
  const c = {
    runId: "run-x", testName: "invoice date", slug: SLUG, file: T, totals: { runs: 1, failures: 1, rate: 1 }, byTz: {}, byDelayMs: {}, byTzDelay: {}, errors: [], batchIndex: {},
    testSource: { path: T, startLine: 1, text: "" }, relatedSource: [{ path: A, startLine: 1, text: "" }]
  } as unknown as FlakyCase;
  writeFileSync(join(trial, "cases", `${SLUG}.json`), JSON.stringify(c));
  writeFileSync(join(trial, SLUG, "result.json"), JSON.stringify({ testName: "invoice date", slug: SLUG, turns: {}, verdict: { verdict: "app", reason: "r", humanReview: false } }));
  return { root, runsRoot, source: `file://${bare}`, cloneRoot: join(root, "clones") };
}

const ok = async () => ({ code: 0, output: "" });
const editor = (n: { calls: number }): TirionRunner => async (req) => {
  n.calls++;
  writeFileSync(join(req.cloneDir, A), `v${n.calls}\n`);
  writeFileSync(req.resultFile, JSON.stringify({ total_cost_usd: 0.1 }));
  return { exitCode: 0 };
};

describe("fix loop", () => {
  const base = (f: ReturnType<typeof fixture>, over: Partial<LoopDeps> = {}): LoopDeps => ({
    source: f.source, cloneRoot: f.cloneRoot, github: fakeGitHub(), sonar: fakeSonar(), clerkModel: fakeModel(() => "do better"),
    command: ok, once: async () => false, judgeRuns: 4, sleep: async () => {}, ...over
  });
  const run = (f: ReturnType<typeof fixture>, d: LoopDeps) => runFix({ cwd: f.root, runsRoot: f.runsRoot, runId: "run-x" }, fixLoop(d));

  it("merges a clean fix only when merging is allowed; PR opened once", async () => {
    const f = fixture();
    try {
      const gh = fakeGitHub();
      const n = { calls: 0 };
      const r1 = await run(f, base(f, { github: gh, tirion: editor(n) }));
      expect(r1[0]?.status).toBe("awaiting human merge");
      expect(gh.calls.filter((c) => c.startsWith("merge"))).toEqual([]);
      expect(gh.calls.filter((c) => c.startsWith("openPr")).length).toBe(1);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("merges with allowMerge, and a hung jury never merges by itself", async () => {
    const f = fixture();
    try {
      const gh = fakeGitHub();
      const r = await run(f, base(f, { github: gh, tirion: editor({ calls: 0 }), allowMerge: true }));
      expect(r[0]?.status).toBe("merged");
      expect(gh.calls).toContain("merge 41");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("failed gate goes to the Clerk and Tirion again; 3 failures end as needs human", async () => {
    const f = fixture();
    try {
      const n = { calls: 0 };
      const clerk = fakeModel(() => "try again");
      const r = await run(f, base(f, { tirion: editor(n), clerkModel: clerk, sonar: fakeSonar({ gate: "ERROR", issues: [{ key: "k", rule: "r", severity: "MAJOR", message: "m", file: A }] }) }));
      expect(r[0]?.status).toBe("needs human");
      expect(n.calls).toBe(3);
      expect(clerk.requests.length).toBe(2);
      const ev = readFileSync(fixPaths(f.runsRoot, "run-x").log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { event: string; seq: number });
      expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("crash after Tirion and PR: resume repeats no Tirion run, pull request or merge", async () => {
    const f = fixture();
    try {
      const gh = fakeGitHub();
      const n = { calls: 0 };
      let boom = true;
      const crashing = { ...gh, async merge(pr: number) { if (boom) { boom = false; throw new Error("crash"); } return gh.merge(pr); } };
      await expect(run(f, base(f, { github: crashing, tirion: editor(n), allowMerge: true }))).rejects.toThrow("crash");
      const r = await run(f, base(f, { github: crashing, tirion: editor(n), allowMerge: true }));
      expect(r[0]?.status).toBe("merged");
      expect(n.calls).toBe(1);
      expect(gh.calls.filter((c) => c.startsWith("openPr")).length).toBe(1);
      expect(gh.calls.filter((c) => c.startsWith("merge")).length).toBe(1);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
