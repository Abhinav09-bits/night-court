import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FlakyCase } from "./case.ts";
import { FixStore, fixPaths, type CaseStatus } from "./fix-state.ts";
import { readJson, RunLog, runPaths } from "./store.ts";
import type { TrialResult } from "./trial.ts";

export interface FixOptions {
  readonly cwd: string;
  readonly runsRoot: string;
  readonly runId: string;
  /** Case filter: lower-case substring of the test name. Default "invoice date". */
  readonly test?: string;
  /** Exactly one case, by slug. Overrides `test`. */
  readonly only?: string;
  /** Shared log (a night run keeps one). Default: the fix log. */
  readonly log?: RunLog;
}

/** What a case runner gets: the case, its trial verdict, its saved state and the shared fix log. */
export interface CaseContext {
  readonly opts: FixOptions;
  readonly flakyCase: FlakyCase;
  readonly trial: TrialResult;
  readonly store: FixStore;
  readonly log: RunLog;
  readonly caseDir: string;
}

export type CaseRunner = (ctx: CaseContext) => Promise<void>;

export interface FixCaseResult {
  readonly testName: string;
  readonly slug: string;
  readonly status: CaseStatus;
  readonly reason: string;
}

/** The newest saved verdict for a case: a re-judge replaces the first one. */
export function savedTrial(trialDir: string, slug: string): TrialResult | undefined {
  return readJson<TrialResult>(join(trialDir, slug, "rejudge.json")) ?? readJson<TrialResult>(join(trialDir, slug, "result.json"));
}

/**
 * npm run fix: for each case with a saved verdict, run the fix loop. A verdict of "needs human" is never fixed.
 * A finished case (merged, awaiting a human merge, needs human) is never worked again.
 */
export async function runFix(o: FixOptions, runner: CaseRunner): Promise<FixCaseResult[]> {
  const paths = fixPaths(o.runsRoot, o.runId);
  const log = o.log ?? new RunLog(paths.log);
  const trialDir = join(runPaths(o.runsRoot, o.runId).dir, "trial");
  const casesDir = join(trialDir, "cases");
  const wanted = o.only ?? (o.test ?? "invoice date").toLowerCase();
  log.append({ event: "fix.started", runId: o.runId, filter: wanted });
  if (!existsSync(casesDir)) throw new Error(`no trial for ${o.runId}: run npm run trial first`);
  const results: FixCaseResult[] = [];
  for (const file of readdirSync(casesDir).filter((n) => n.endsWith(".json")).sort()) {
    const flakyCase = readJson<FlakyCase>(join(casesDir, file));
    if (!flakyCase || (o.only ? flakyCase.slug !== o.only : !flakyCase.testName.toLowerCase().includes(wanted))) continue;
    const slug = flakyCase.slug;
    const trial = savedTrial(trialDir, slug);
    if (!trial) {
      log.append({ event: "case.skipped", case: slug, reason: "no saved trial verdict" });
      continue;
    }
    const store = new FixStore(paths.state(slug), {
      runId: o.runId, slug, testName: flakyCase.testName, verdict: trial.verdict.verdict, humanReview: trial.verdict.humanReview
    });
    const s = store.state;
    if (s.status !== "running") {
      log.append({ event: "case.already_finished", case: slug, status: s.status });
    } else if (trial.verdict.verdict === "needs human") {
      store.setStatus("needs human", `trial verdict: ${trial.verdict.reason}`);
      log.append({ event: "case.needs_human", case: slug, reason: trial.verdict.reason });
    } else {
      log.append({ event: "case.started", case: slug, verdict: trial.verdict.verdict, humanReview: s.humanReview, attemptsSoFar: s.attempts });
      await runner({ opts: o, flakyCase, trial, store, log, caseDir: paths.caseDir(slug) });
    }
    results.push({ testName: flakyCase.testName, slug, status: store.state.status, reason: store.state.statusReason ?? "" });
    log.append({ event: "case.finished", case: slug, status: store.state.status });
  }
  log.append({ event: "fix.finished", cases: results.length });
  return results;
}
