import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FlakyCase } from "../src/case.ts";
import { checkDiff, judge, rerunPlan, type DiffFile } from "../src/judge.ts";

const T = "demo-app/tests/flaky/flaky.test.ts";
const A = "demo-app/src/orders.ts";
const c = {
  file: T, testName: "t", testSource: { path: T, startLine: 1, text: "" }, relatedSource: [{ path: A, startLine: 1, text: "" }],
  byTzDelay: { "UTC|0": { runs: 10, failures: 0 }, "Asia/Tokyo|0": { runs: 10, failures: 9 } }
} as unknown as FlakyCase;
const f = (path: string, added: string[], removed: string[], status: DiffFile["status"] = "modified"): DiffFile => ({ path, status, added, removed });

describe("diff rules", () => {
  it("accepts a plain app fix", () => {
    const v = checkDiff([f(A, ["  return d.toISOString().slice(0, 10);"], ["  return d.toLocaleDateString();"])], c);
    expect(v).toMatchObject({ ok: true, testsChanged: false });
  });
  it("rejects deleted, skipped, weakened tests, retries, sleeps and unrelated files", () => {
    const bad = (d: DiffFile[]) => checkDiff(d, c).ok;
    expect(bad([f(T, [], [], "deleted")])).toBe(false);
    expect(bad([f(T, ['  it.skip("x", () => {});'], [])])).toBe(false);
    expect(bad([f(T, [], ["    expect(a).toBe(1);"])])).toBe(false);
    expect(bad([f(T, ["    expect(a).toBeDefined();"], ["    expect(a).toBe(1);"])])).toBe(false);
    expect(bad([f(T, [], ['  it("works", () => {'])])).toBe(false);
    expect(bad([f(A, ["  await sleep(50);"], [])])).toBe(false);
    expect(bad([f(A, ["  retry: 3,"], [])])).toBe(false);
    expect(bad([f("package.json", ['"x": 1'], [])])).toBe(false);
    expect(bad([])).toBe(false);
  });
  it("does not count an import line as an assertion", () => {
    const v = checkDiff([f(T, ['import { describe, it, expect } from "vitest";'], ['import { describe, expect, it } from "vitest";'])], c);
    expect(v).toMatchObject({ ok: true, testsChanged: true });
    expect(checkDiff([f(T, [], ["    expect.assertions(1);"])], c).ok).toBe(false);
    expect(checkDiff([f(T, [], ["    assert(x);"])], c).ok).toBe(false);
  });
  it("allows a same-strength assertion edit but flags it for human merge", () => {
    const v = checkDiff([f(T, ["    expect(a).toBe(2);"], ["    expect(a).toBe(1);"])], c);
    expect(v).toMatchObject({ ok: true, testsChanged: true });
  });
});

describe("rerun plan", () => {
  it("is 200 runs, half under the failing condition", () => {
    const p = rerunPlan(c);
    expect(p.length).toBe(200);
    expect(p.filter((x) => x.failing).length).toBe(100);
    expect(p.filter((x) => x.failing).every((x) => x.tz === "Asia/Tokyo")).toBe(true);
  });
});

describe("judge", () => {
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), "nc-judge-"));
    const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
    g("init", "-q", "-b", "main");
    g("config", "user.name", "t");
    g("config", "user.email", "t@t");
    mkdirSync(join(dir, "demo-app", "src"), { recursive: true });
    writeFileSync(join(dir, A), "a\n");
    g("add", ".");
    g("commit", "-q", "-m", "base");
    return { dir, base: g("rev-parse", "HEAD") };
  }
  const ok = async () => ({ code: 0, output: "" });

  it("passes only with 200 passing reruns, stable tests and typecheck", async () => {
    const { dir, base } = repo();
    try {
      writeFileSync(join(dir, A), "b\n");
      let n = 0;
      const r = await judge({ cloneDir: dir, baseSha: base, flakyCase: c, command: ok, once: async () => (n++, false) });
      expect(r).toMatchObject({ passed: true, reruns: { runs: 200, passes: 200 } });
      expect(n).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("fails on a single failing rerun, a failing typecheck, or a bad diff (no reruns then)", async () => {
    const { dir, base } = repo();
    try {
      writeFileSync(join(dir, A), "b\n");
      const one = await judge({ cloneDir: dir, baseSha: base, flakyCase: c, command: ok, once: async (_, i) => i === 77 });
      expect(one.passed).toBe(false);
      expect(one.reasons.join()).toMatch(/200 passes are needed/);
      const tsc = await judge({ cloneDir: dir, baseSha: base, flakyCase: c, once: async () => false, command: async (_c, a) => (a[0] === "tsc" ? { code: 1, output: "TS1" } : { code: 0, output: "" }) });
      expect(tsc).toMatchObject({ passed: false, typecheckOk: false });
      writeFileSync(join(dir, "unrelated.txt"), "x");
      let ran = 0;
      const diff = await judge({ cloneDir: dir, baseSha: base, flakyCase: c, command: ok, once: async () => (ran++, false) });
      expect(diff.passed).toBe(false);
      expect(ran).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
