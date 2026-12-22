import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CaseFix } from "./fix-state.ts";
import { readJson, redact, runPaths } from "./store.ts";
import { buildSummary } from "./summary.ts";

type Ev = { event: string; ts?: string; seq?: number; [k: string]: unknown };

interface TrialResult {
  testName: string;
  slug: string;
  verdict: { verdict: string; reason: string; humanReview?: boolean };
}

interface TirionResult {
  exit_code?: number;
  error?: string;
  tools?: { denials?: number; errors?: number };
  permissions?: { denied?: number };
}

const str = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v));
const clip = (s: string, n = 200): string => {
  const one = redact(s).replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const hours = (ms: number): string => `${(ms / 3_600_000).toFixed(2)} h`;
const dur = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

function readEvents(path: string): Ev[] {
  const out: Ev[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line) as Ev;
      if (typeof e.event === "string") out.push(e);
    } catch {
      /* torn line */
    }
  }
  return out;
}

function readDirJson<T>(dir: string, pick: (name: string) => string): T[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .map((n) => readJson<T>(pick(n)))
    .filter((x): x is T => x !== undefined && x !== null);
}

/** The headline comes from the biggest real event, using fixed templates. Counts only; nothing is invented. */
function headline(cases: readonly CaseFix[], trials: readonly TrialResult[], hung: number, failedAttempts: number, h: number): string {
  const merged = cases.filter((c) => c.status === "merged");
  const waiting = cases.filter((c) => c.status === "awaiting human merge");
  if (merged.length > 0) return `${merged.length} FLAKY TEST${merged.length > 1 ? "S" : ""} FIXED AND MERGED OVERNIGHT`;
  if (waiting.length > 0) return `${waiting.length} FIX READY, WAITING FOR A HUMAN TO MERGE${hung > 0 ? ` — ${hung} JUR${hung > 1 ? "IES" : "Y"} HUNG` : ""}`;
  if (hung > 0) return `${hung} HUNG JUR${hung > 1 ? "IES" : "Y"} AFTER A ${h.toFixed(1)}-HOUR SITTING`;
  if (failedAttempts > 0) return `${failedAttempts} REPAIR ATTEMPT${failedAttempts > 1 ? "S" : ""} FAILED, NOBODY MERGED`;
  if (trials.length > 0) return `${trials.length} CASE${trials.length > 1 ? "S" : ""} HEARD, NO REPAIRS NEEDED`;
  return `QUIET NIGHT: ${h.toFixed(1)} HOURS, NO CASES FILED`;
}

export function buildReport(runsRoot: string, runId: string): string {
  const paths = runPaths(runsRoot, runId);
  const meta = readJson<{ hours: number; status: string; model?: string }>(paths.meta);
  if (!meta) throw new Error(`no readable meta.json for ${runId}`);
  if (!existsSync(paths.log)) throw new Error(`no log.jsonl for ${runId}`);
  const s = buildSummary(runsRoot, runId);
  const ev = readEvents(paths.log);
  const count = (name: string) => ev.filter((e) => e.event === name).length;

  const trialDir = join(paths.dir, "trial");
  const trials = readDirJson<TrialResult>(join(trialDir, "cases"), (n) => join(trialDir, n.replace(/\.json$/, ""), "result.json"));
  const fixDir = join(paths.dir, "fix");
  const fixes = existsSync(fixDir)
    ? readdirSync(fixDir).sort().map((n) => readJson<CaseFix>(join(fixDir, n, "state.json"))).filter((x): x is CaseFix => !!x)
    : [];
  const fixBySlug = new Map(fixes.map((f) => [f.slug, f]));

  const hung = trials.filter((t) => t.verdict.verdict === "needs human");
  const failedAttempts = ev.filter((e) => e.event === "attempt.failed");

  const L: string[] = [];
  L.push(`# THE NIGHT COURT TIMES`, "", `*Run ${runId}${meta.model ? ` · model ${meta.model}` : ""} · status: ${meta.status}*`, "");
  L.push(`## ${headline(fixes, trials, hung.length, failedAttempts.length, s.actualHours)}`, "");

  // NEEDS YOUR ATTENTION
  L.push("## NEEDS YOUR ATTENTION", "");
  const attention: string[] = [];
  for (const f of fixes) {
    for (const k of Object.keys(f.steps).sort()) {
      const m = /^a(\d+)\.pr$/.exec(k);
      if (m && f.status !== "merged") {
        const pr = f.steps[k] as { number: number; url: string };
        attention.push(`- Open pull request #${pr.number}: ${pr.url} (${f.status}${f.statusReason ? `: ${f.statusReason}` : ""})`);
      }
    }
    if (f.status === "needs human") attention.push(`- Case "${f.testName}" needs a human: ${f.statusReason ?? "no reason saved"}`);
  }
  for (const t of hung) attention.push(`- Hung jury / needs human: "${t.testName}" — ${t.verdict.reason}`);
  L.push(...(attention.length > 0 ? attention : ["- Nothing: no open pull request, hung jury or needs-human case in this run's files."]), "");

  // numbers
  L.push("## The night in numbers", "");
  L.push(`- Start: ${s.start}`, `- End (last log event): ${s.end}`, `- Hours: ${s.actualHours} (planned ${s.plannedHours})`);
  L.push(`- Longest gap between log events: ${dur(s.longestGapMs)} (${s.longestGap.from} → ${s.longestGap.to})`);
  L.push(`- Rounds: ${count("round.finished")}`, `- Batches completed: ${s.uniqueBatchesCompleted} (${s.batchFiles} batch files)`);
  L.push(`- Test runs: ${s.totalRuns}`, `- Duplicate batches: ${s.duplicateBatches.length}`, "");

  // court
  L.push("## Court report", "");
  if (trials.length === 0) L.push("- No case went to trial.");
  for (const t of trials) L.push(`- **${t.testName}** — ${t.verdict.verdict}: ${t.verdict.reason}`);
  L.push("");

  // surgery
  L.push("## Surgery", "");
  if (fixes.length === 0) L.push("- No surgery was attempted.");
  for (const f of fixes) {
    L.push(`### ${f.testName}`, "", `- Status: ${f.status}${f.statusReason ? ` — ${f.statusReason}` : ""}`);
    const attempts = Object.keys(f.steps).map((k) => /^a(\d+)\.surgeon$/.exec(k)?.[1]).filter((x): x is string => !!x).map(Number).sort((a, b) => a - b);
    for (const n of attempts) {
      const sg = f.steps[`a${n}.surgeon`] as { exitCode: number; costUsd?: number; durationMs?: number };
      const judge = f.steps[`a${n}.judge`] as { passed: boolean; reasons: string[]; reruns?: { runs: number; passes: number } } | undefined;
      const pr = f.steps[`a${n}.pr`] as { number: number; url: string } | undefined;
      const sonar = f.steps[`a${n}.sonar`] as { status: string; issues: unknown[] } | undefined;
      const parts = [
        `Tirion exit ${sg.exitCode}${sg.durationMs ? ` after ${dur(sg.durationMs)}` : ""}`,
        `Judge: ${judge ? (judge.passed ? `passed${judge.reruns ? ` (${judge.reruns.passes}/${judge.reruns.runs} reruns)` : ""}` : `failed (${judge.reasons.map((r) => clip(r, 120)).join("; ")})`) : "not reached"}`,
        `SonarQube gate: ${sonar ? `${sonar.status}, ${sonar.issues.length} new issue(s)` : "not reached"}`,
        `PR: ${pr ? `#${pr.number} ${pr.url}` : "none"}`
      ];
      L.push(`- Attempt ${n}: ${parts.join(" · ")}`);
    }
    L.push(`- Merged or waiting: ${f.status === "merged" ? "merged" : f.status === "awaiting human merge" ? "waiting for a person" : f.status}`, "");
  }

  // what went wrong
  L.push("## WHAT WENT WRONG", "");
  const wrong: string[] = [];
  for (const e of failedAttempts) wrong.push(`- Failed attempt ${str(e.attempt)} on ${str(e.case)}: ${clip(str(e.reason))} (${str(e.ts)})`);
  const groups: [string, string][] = [
    ["model.call.failed", "Failed AI call"],
    ["model.call.refused", "AI call refused (cap)"],
    ["agent.turn.failed", "Agent turn failed"],
    ["turn.invalid", "Invalid agent turn"],
    ["turn.repair_failed", "Turn repair failed"],
    ["night.task_failed", "Task failed, backing off"],
    ["night.task_gave_up", "Task given up"],
    ["night.trials_paused", "Trials paused (quota)"],
    ["tirion.connection_lost", "Tirion connection lost, retried"],
    ["workflow.failed", "Workflow failed"],
    ["case.needs_human", "Case needs a human"],
    ["report.failed", "Report failed"]
  ];
  for (const [name, label] of groups) {
    const hits = ev.filter((e) => e.event === name);
    if (hits.length === 0) continue;
    const first = hits[0] as Ev;
    const detail = first.error ?? first.reason ?? first.problem ?? first.task ?? "";
    wrong.push(`- ${label}: ${hits.length}× (first at ${str(first.ts)}${detail ? `: ${clip(str(detail))}` : ""})`);
  }
  const quotaHits = ev.filter((e) => e.event === "model.call.failed" && /429|quota|rate.?limit/i.test(str(e.error))).length;
  if (quotaHits > 0) wrong.push(`- Quota / rate limit errors among failed AI calls: ${quotaHits}`);
  for (const f of fixes) {
    for (const k of Object.keys(f.steps).sort()) {
      if (!/^a\d+\.surgeon$/.test(k)) continue;
      const sg = f.steps[k] as { resultFile?: string; exitCode: number };
      const r = sg.resultFile && existsSync(sg.resultFile) ? readJson<TirionResult>(sg.resultFile) : readJson<TirionResult>(join(fixDir, f.slug, `${k.split(".")[0]}.tirion-result.json`));
      const denied = (r?.permissions?.denied ?? 0) + (r?.tools?.denials ?? 0);
      if (denied > 0) wrong.push(`- Refused commands in ${k.split(".")[0]} on ${f.slug}: ${denied} (from ${k.split(".")[0]}.tirion-result.json)${r?.error ? `; ${clip(r.error, 160)}` : ""}`);
    }
  }
  const retries = count("turn.repaired");
  if (retries > 0) wrong.push(`- Invalid turns repaired: ${retries}`);
  L.push(...(wrong.length > 0 ? wrong : ["- Nothing: the log has no failed attempt, failed AI call, quota pause, retry or refused command."]), "");

  // verification
  L.push("## How to check every number", "", `All paths are under runs/${runId}/.`, "");
  L.push("- Start, hours planned: `meta.json` (`startedAt`, `hours`). End, hours, longest gap: first and last `ts` and the biggest difference between neighbouring `ts` in `log.jsonl`.");
  L.push("- Rounds: count of `round.finished` events in `log.jsonl`.");
  L.push("- Batches and duplicates: `batch.completed` events in `log.jsonl`, grouped by `batchId`; more than one per id is a duplicate. Batch files: `batches/*.json`.");
  L.push("- Test runs: the sum of `runs` lengths over `batches/*.json`.");
  L.push("- Court report: `trial/<case>/result.json` (`verdict`) and `verdict` events in `log.jsonl`.");
  L.push("- Surgery: `fix/<case>/state.json` (steps `aN.surgeon`, `aN.judge`, `aN.pr`, `aN.sonar`, `status`) and `fix/<case>/aN.tirion-result.json`.");
  L.push("- Wrong: `attempt.failed`, `model.call.failed`, `model.call.refused`, `agent.turn.failed`, `turn.invalid`, `turn.repair_failed`, `night.task_failed`, `night.task_gave_up`, `night.trials_paused`, `tirion.connection_lost` events in `log.jsonl`; refused commands from `permissions.denied` and `tools.denials` in the Tirion result files.", "");
  return L.join("\n");
}

export function writeReport(runsRoot: string, runId: string): string {
  const text = buildReport(runsRoot, runId);
  const file = join(runPaths(runsRoot, runId).dir, "morning-report.md");
  writeFileSync(file, text);
  return file;
}
