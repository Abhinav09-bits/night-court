import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { summaryForAI } from "./case.ts";
import { runClerk } from "./clerk.ts";
import { commitAll, prepareClone, type CloneInfo } from "./clone.ts";
import type { CaseContext, CaseRunner } from "./fix.ts";
import { logHandoff } from "./fix-state.ts";
import type { SonarIssue } from "./fix-types.ts";
import type { GitHubClient } from "./github.ts";
import { judge, type CommandRunner, type JudgeResult, type OnceRunner } from "./judge.ts";
import { waitForGate, type GateStatus, type SonarClient } from "./sonar.ts";
import { runSurgeon, type TirionRunner } from "./surgeon.ts";

export const MAX_ATTEMPTS = 3;

export interface LoopDeps {
  readonly source: string;
  readonly cloneRoot?: string;
  readonly nodeModulesFrom?: string;
  readonly github: GitHubClient;
  readonly sonar: SonarClient;
  readonly clerkModel: ModelProvider;
  readonly tirion?: TirionRunner;
  readonly once?: OnceRunner;
  readonly command?: CommandRunner;
  readonly judgeRuns?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly sonarWaitMs?: number;
  /** Waits for a lost connection before the case is put aside. */
  readonly maxConnectionRetries?: number;
  /** Merges stay off until the user allows the first real one. */
  readonly allowMerge?: boolean;
}

interface PrStep {
  readonly number: number;
  readonly url: string;
}
interface GateStep {
  readonly status: GateStatus;
  readonly issues: SonarIssue[];
}

function buildPrompt(ctx: CaseContext, open: SonarIssue[], extra: string | undefined): string {
  const t = ctx.trial;
  return [
    `Fix the flaky test "${ctx.flakyCase.testName}" in this repository. Verdict: ${t.verdict.verdict} (${t.verdict.reason}).`,
    "Rules: never delete, skip or loosen a test or assertion; add no retries or sleeps; change only files related to this case; do not use the network.",
    "Commands: any request for approval fails this attempt. Run only plain single commands, one test run at a time: no $(...) or backticks, no loops, no inline scripts, no `npm test`. Do not run the whole suite or repeat runs across timezones; the Judge does that after you. An earlier attempt may have left edits here: check them with git diff.",
    "## Case", JSON.stringify(summaryForAI(ctx.flakyCase), null, 1),
    "## Both arguments (trial turns)", JSON.stringify(t.turns, null, 1),
    "## Open SonarQube issues in related files", open.length ? JSON.stringify(open.slice(0, 25), null, 1) : "none",
    ...(extra ? ["## Instructions for this attempt", extra] : [])
  ].join("\n\n");
}

/** The fix loop for one case: Surgeon, Judge, pull request, SonarQube; on failure the Clerk, then again. 3 attempts. */
export function fixLoop(deps: LoopDeps): CaseRunner {
  return async (ctx) => {
    const { store, log, flakyCase: c } = ctx;
    const slug = c.slug;
    const trialCaseDir = join(ctx.opts.runsRoot, ctx.opts.runId, "trial", slug);
    const clone = (
      await store.once<CloneInfo>("clone", async () =>
        prepareClone({ source: deps.source, runId: ctx.opts.runId, slug, ...(deps.cloneRoot ? { cloneRoot: deps.cloneRoot } : {}), ...(deps.nodeModulesFrom ? { nodeModulesFrom: deps.nodeModulesFrom } : {}) })
      )
    ).value;
    const open = await deps.sonar.openIssues([c.testSource.path, ...c.relatedSource.map((s) => s.path)]).catch(() => [] as SonarIssue[]);
    let extra: string | undefined;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (store.state.attempts < attempt) {
        store.state.attempts = attempt;
        store.save();
      }
      const prompt = buildPrompt(ctx, open, extra);
      const { run } = await runSurgeon({
        store, log, slug, caseDir: ctx.caseDir, cloneDir: clone.dir, attempt, prompt,
        ...(deps.tirion ? { runner: deps.tirion } : {}), ...(deps.maxConnectionRetries !== undefined ? { maxConnectionRetries: deps.maxConnectionRetries } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {})
      });
      let reason: string | undefined;
      let issues: SonarIssue[] = [];
      if (run.exitCode !== 0) {
        reason = `Tirion exited with code ${run.exitCode} (a refused action also fails the attempt)`;
      } else {
        const j = (
          await store.once<JudgeResult>(`a${attempt}.judge`, async () => {
            logHandoff(log, slug, "omega", "judge", { attempt });
            const r = await judge({
              cloneDir: clone.dir, baseSha: clone.baseSha, flakyCase: c,
              ...(deps.once ? { once: deps.once } : {}), ...(deps.command ? { command: deps.command } : {}), ...(deps.judgeRuns ? { total: deps.judgeRuns } : {})
            });
            logHandoff(log, slug, "judge", "omega", { attempt, passed: r.passed, passes: r.reruns.passes, runs: r.reruns.runs, testsChanged: r.testsChanged, reasons: r.reasons.slice(0, 5) });
            return r;
          })
        ).value;
        if (j.testsChanged) store.state.humanReview = true;
        if (!j.passed) {
          reason = `Judge: ${j.reasons.join("; ")}`;
        } else {
          commitAll(clone.dir, `Fix flaky test: ${c.testName}`);
          const pr = (
            await store.once<PrStep>(`a${attempt}.pr`, async () => {
              await deps.github.push(clone.dir, clone.branch);
              const p = await deps.github.openPr({
                head: clone.branch, base: "main", title: `Fix flaky test: ${c.testName}`,
                body: `Night Court case ${slug}. Verdict: ${ctx.trial.verdict.verdict}. Human review: ${store.state.humanReview}.`
              });
              logHandoff(log, slug, "omega", "github", { attempt, pullRequest: p.number, url: p.url });
              return p;
            })
          ).value;
          const g = (
            await store.once<GateStep>(`a${attempt}.sonar`, async () => {
              const w = await waitForGate(deps.sonar, pr.number, { ...(deps.sonarWaitMs !== undefined ? { timeoutMs: deps.sonarWaitMs } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) });
              const found = w.status === "OK" || w.status === "ERROR" ? await deps.sonar.newIssues(pr.number) : [];
              logHandoff(log, slug, "sonarqube", "omega", { attempt, pullRequest: pr.number, gate: w.status, newIssues: found.length, waitedMs: w.waitedMs });
              return { status: w.status, issues: found };
            })
          ).value;
          issues = g.issues;
          if (g.status !== "OK") reason = `SonarQube gate: ${g.status === "NO_RESULT" ? "no result in time (counts as not passed)" : "failed"}; ${g.issues.length} new issue(s)`;
          else if (g.issues.length > 0) reason = `SonarQube found ${g.issues.length} new issue(s)`;
          else {
            if (store.state.humanReview) {
              const hungJury = ctx.trial.verdict.verdict === "hung jury";
              const testEdited = Object.keys(store.state.steps).some((k) => /^a\d+\.judge$/.test(k) && (store.state.steps[k] as { testsChanged?: boolean }).testsChanged === true);
              const why = hungJury && testEdited ? "hung jury and a test file was edited" : hungJury ? "hung jury" : "a test file was edited";
              store.setStatus("awaiting human merge", `PR #${pr.number} passed every check; a person merges (${why})`);
            } else if (!deps.allowMerge) {
              store.setStatus("awaiting human merge", `PR #${pr.number} passed every check; merging is not enabled yet`);
            } else {
              await store.once("merge", async () => {
                const m = await deps.github.merge(pr.number);
                logHandoff(log, slug, "omega", "github", { merge: pr.number, merged: m.merged });
                return m;
              });
              store.setStatus("merged", `PR #${pr.number}`);
            }
            return;
          }
        }
      }
      log.append({ event: "attempt.failed", case: slug, attempt, reason });
      if (attempt === MAX_ATTEMPTS) break;
      const clerk = await runClerk({
        provider: deps.clerkModel, store, log, slug, caseDir: ctx.caseDir, trialCaseDir, attempt, judgeReason: reason ?? "", sonarIssues: issues, ...(deps.sleep ? { sleep: deps.sleep } : {})
      });
      extra = clerk.instructions;
    }
    store.setStatus("needs human", `${MAX_ATTEMPTS} attempts failed`);
  };
}
