import { execFile, execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { gitBin } from "./bin.ts";
import type { FlakyCase } from "./case.ts";
import { cloneEnv } from "./clone.ts";
import { DELAYS_MS, runFileOnce, TIMEZONES } from "./detective.ts";

export const JUDGE_RUNS = 200;

export interface DiffFile {
  readonly path: string;
  readonly status: "added" | "deleted" | "modified";
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export function isTestFile(path: string): boolean {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || /(^|\/)tests?\//.test(path);
}

/** Everything Tirion changed since the base commit, committed or not, as parsed hunks. */
export function readDiff(cloneDir: string, baseSha: string): DiffFile[] {
  const run = (args: string[]): string => execFileSync(gitBin(), args, { cwd: cloneDir, env: cloneEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  run(["add", "-A"]);
  const text = run(["diff", "--cached", "--no-color", "--no-renames", "-U0", baseSha]);
  const files: { path: string; status: DiffFile["status"]; added: string[]; removed: string[] }[] = [];
  let cur: (typeof files)[number] | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
      cur = { path: m?.[2] ?? "?", status: "modified", added: [], removed: [] };
      files.push(cur);
    } else if (!cur) continue;
    else if (line.startsWith("new file mode")) cur.status = "added";
    else if (line.startsWith("deleted file mode")) cur.status = "deleted";
    else if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;
    else if (line.startsWith("+")) cur.added.push(line.slice(1));
    else if (line.startsWith("-")) cur.removed.push(line.slice(1));
  }
  return files;
}

/** A use of expect/assert or a matcher call. An import line that only names `expect` is not an assertion. */
const ASSERTION = /\b(expect|assert)\s*[.(<]|\.(toBe|toEqual|toThrow|toMatch|toContain)\w*\(/;
const TEST_DECL = /\b(?:it|test|describe)\s{0,20}(?:\.\w{1,20})?\s{0,20}\(/;
const SKIPS = /\.(skip|todo)\b|\b(xit|xtest|xdescribe)\s*\(|\bit\.fails\b/;
const RETRIES_SLEEPS = /\bretry\b|\bretries\b|\bretryTimes\b|\bsleep\s*\(|\bsetTimeout\s*\(|\bwaitFor\s*\(|\bdelay\s*\(/i;
/** Matchers that accept more than the exact value they replace. */
const LOOSE = /\.(toBeDefined|toBeTruthy|toBeFalsy|toBeNull|toBeUndefined|toBeGreaterThan|toBeLessThan|toBeGreaterThanOrEqual|toBeLessThanOrEqual|toBeTypeOf|toContain|toMatch|toBeCloseTo|toHaveLength)\b|expect\.(anything|any|stringContaining|objectContaining)|\.not\./;
const matcher = (l: string): string => l.match(/\)\s*\.(\w+)/)?.[1] ?? "";
const norm = (l: string): string => l.replace(/\s+/g, " ").trim();

export interface DiffVerdict {
  readonly ok: boolean;
  readonly reasons: readonly string[];
  /** The diff touches a test file: the pull request is opened but the merge is left to a person. */
  readonly testsChanged: boolean;
}

/** Plain-code diff rules. Conservative on purpose: a doubtful edit is rejected and goes back with the reason. */
export function checkDiff(files: readonly DiffFile[], c: Pick<FlakyCase, "testSource" | "relatedSource">): DiffVerdict {
  const reasons: string[] = [];
  const related = c.relatedSource.map((s) => s.path);
  const relatedDirs = new Set(related.map((p) => dirname(p)));
  if (files.length === 0) reasons.push("the diff is empty");
  for (const f of files) {
    const own = f.path === c.testSource.path || related.includes(f.path);
    const sibling = !isTestFile(f.path) && relatedDirs.has(dirname(f.path));
    if (!own && !sibling) reasons.push(`${f.path}: file is unrelated to this case`);
    if (f.status === "deleted" && (isTestFile(f.path) || f.path === c.testSource.path)) reasons.push(`${f.path}: a test file was deleted`);
    for (const l of f.added) {
      if (SKIPS.test(l)) reasons.push(`${f.path}: adds a skipped test (${norm(l).slice(0, 80)})`);
      if (RETRIES_SLEEPS.test(l)) reasons.push(`${f.path}: adds a retry or sleep (${norm(l).slice(0, 80)})`);
    }
    if (isTestFile(f.path) && f.status !== "added") {
      const added = f.added.map(norm);
      const removedAsserts = f.removed.filter((l) => ASSERTION.test(l));
      const addedAsserts = f.added.filter((l) => ASSERTION.test(l));
      for (const r of f.removed.filter((l) => TEST_DECL.test(l))) {
        if (!added.includes(norm(r))) reasons.push(`${f.path}: removes or renames a test (${norm(r).slice(0, 80)})`);
      }
      if (addedAsserts.length < removedAsserts.length) reasons.push(`${f.path}: removes an assertion (${removedAsserts.length} removed, ${addedAsserts.length} added)`);
      for (const r of removedAsserts) {
        if (added.includes(norm(r))) continue; // moved or reindented, same text
        const m = matcher(r);
        const same = addedAsserts.find((a) => matcher(a) === m && !LOOSE.test(a));
        if (m === "" || !same) reasons.push(`${f.path}: changes an assertion in a way that may loosen it (${norm(r).slice(0, 80)})`);
        else if (LOOSE.test(r) === false && LOOSE.test(same)) reasons.push(`${f.path}: loosens an assertion (${norm(same).slice(0, 80)})`);
      }
    }
  }
  return { ok: reasons.length === 0, reasons, testsChanged: files.some((f) => isTestFile(f.path)) };
}

export interface RerunCondition {
  readonly tz: string;
  readonly delayMs: number;
  readonly failing: boolean;
}

/** 200 conditions: half the worst-failing ones from the Detective's data, half spread over every other timezone and delay. */
export function rerunPlan(c: Pick<FlakyCase, "byTzDelay">, total = JUDGE_RUNS): RerunCondition[] {
  const worst = Object.entries(c.byTzDelay)
    .filter(([, t]) => t.failures > 0)
    .sort((a, b) => b[1].failures / b[1].runs - a[1].failures / a[1].runs)
    .slice(0, 2)
    .map(([k]) => k.split("|") as [string, string]);
  if (worst.length === 0) worst.push([TIMEZONES[1], String(DELAYS_MS[0])]);
  const others: [string, number][] = [];
  for (const tz of TIMEZONES) for (const d of DELAYS_MS) others.push([tz, d]);
  const half = total / 2;
  return Array.from({ length: total }, (_, i) =>
    i < half
      ? { tz: worst[i % worst.length]![0], delayMs: Number(worst[i % worst.length]![1]), failing: true }
      : { tz: others[(i - half) % others.length]![0], delayMs: others[(i - half) % others.length]![1], failing: false }
  );
}

/** Runs the case's test once; resolves true when it FAILED. */
export type OnceRunner = (cond: RerunCondition, index: number) => Promise<boolean>;

export function realOnce(cloneDir: string, c: Pick<FlakyCase, "file" | "testName">): OnceRunner {
  return async (cond, index) => {
    const rec = await runFileOnce(cloneDir, c.file, index, { tz: cond.tz, seed: index + 1, delayMs: cond.delayMs, shuffleSeed: 5000 + index });
    const t = rec.tests.find((x) => x.name === c.testName);
    return !t || t.status !== "passed"; // a missing result is a failure, not a pass
  };
}

export interface CommandResult {
  readonly code: number;
  readonly output: string;
}
export type CommandRunner = (cmd: string, args: string[], cwd: string) => Promise<CommandResult>;

/** Real commands run with the same scrubbed environment as the Detective. */
export const realCommand: CommandRunner = (cmd, args, cwd) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, env: cloneEnv(), timeout: 600_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, output: `${stdout}\n${stderr}`.trim().slice(-1500) });
    });
  });

export interface JudgeResult {
  readonly passed: boolean;
  readonly reasons: readonly string[];
  readonly testsChanged: boolean;
  readonly reruns: { readonly runs: number; readonly passes: number };
  readonly stableOk: boolean | undefined;
  readonly typecheckOk: boolean | undefined;
}

export interface JudgeOptions {
  readonly cloneDir: string;
  readonly baseSha: string;
  readonly flakyCase: FlakyCase;
  readonly once?: OnceRunner;
  readonly command?: CommandRunner;
  readonly total?: number;
  readonly concurrency?: number;
}

/** The Judge: diff rules, then typecheck, stable tests, then 200 reruns that must all pass. No AI. */
export async function judge(o: JudgeOptions): Promise<JudgeResult> {
  const total = o.total ?? JUDGE_RUNS;
  const diff = checkDiff(readDiff(o.cloneDir, o.baseSha), o.flakyCase);
  const none = { runs: 0, passes: 0 };
  if (!diff.ok) return { passed: false, reasons: diff.reasons, testsChanged: diff.testsChanged, reruns: none, stableOk: undefined, typecheckOk: undefined };
  const cmd = o.command ?? realCommand;
  const reasons: string[] = [];
  const tc = await cmd("npx", ["tsc", "--noEmit"], o.cloneDir);
  if (tc.code !== 0) reasons.push(`typecheck failed: ${tc.output.slice(-600)}`);
  const stable = await cmd("npx", ["vitest", "run", "--config", "vitest.config.ts"], o.cloneDir);
  if (stable.code !== 0) reasons.push(`stable tests failed: ${stable.output.slice(-600)}`);
  const once = o.once ?? realOnce(o.cloneDir, o.flakyCase);
  const plan = rerunPlan(o.flakyCase, total);
  let passes = 0;
  let runs = 0;
  const width = o.concurrency ?? 4;
  for (let i = 0; i < plan.length && reasons.length === 0; i += width) {
    const chunk = plan.slice(i, i + width);
    const failed = await Promise.all(chunk.map((cond, j) => once(cond, i + j)));
    runs += chunk.length;
    passes += failed.filter((f) => !f).length;
    const bad = chunk.find((_, j) => failed[j]);
    if (bad) reasons.push(`the test failed ${runs - passes} of ${runs} reruns (first failure under ${bad.tz}, delay ${bad.delayMs} ms); 200 passes are needed`);
  }
  return { passed: reasons.length === 0 && passes === total, reasons, testsChanged: diff.testsChanged, reruns: { runs, passes }, stableOk: stable.code === 0, typecheckOk: tc.code === 0 };
}
