import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CaseFix } from "./fix-state.ts";
import { renderHtml, type ReportFront } from "./report-html.ts";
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
/** The full text on one line: whitespace collapsed, secrets redacted, nothing cut off. */
const clip = (s: string): string => redact(s).replace(/\s+/g, " ").trim();

const IST_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const UTC_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hour12: false });
/** A timestamp in IST first, with the UTC time in small print. Unparseable input is returned unchanged. */
function when(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return `${IST_FMT.format(d).replace(",", "")} IST <small>${UTC_FMT.format(d)} UTC</small>`;
}

/** Why a pull request waits for a person, from the saved verdict and judge steps; undefined when no review rule applies. */
function waitCause(f: CaseFix): string | undefined {
  const hungJury = f.verdict === "hung jury";
  const testEdited = Object.keys(f.steps).some((k) => /^a\d+\.judge$/.test(k) && (f.steps[k] as { testsChanged?: boolean }).testsChanged === true);
  if (hungJury && testEdited) return "the jury hung and a test file was edited";
  if (hungJury) return "the jury hung";
  if (testEdited) return "a test file was edited";
  return undefined;
}

const COURT_OR_FIX = /^(trial\.|verdict$|case\.|fix\.|attempt\.|handoff$|rerun\.|agent\.turn|clerk\.|rejudge\.)/;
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
function headline(cases: readonly CaseFix[], trials: readonly TrialResult[], hung: number, needsHuman: number, failedAttempts: number, h: number): string {
  const merged = cases.filter((c) => c.status === "merged");
  const waiting = cases.filter((c) => c.status === "awaiting human merge");
  const name = (c: CaseFix): string => `${clip(c.testName).replace(/^intentionally flaky\s+/i, "").split(" ")[0]} test`;
  if (merged.length > 0) return merged.length === 1 ? `${name(merged[0] as CaseFix)} fixed and merged overnight` : `${merged.length} flaky tests fixed and merged overnight`;
  if (waiting.length > 0) return waiting.length === 1 ? `${name(waiting[0] as CaseFix)} found guilty, fix awaits your signature` : `${waiting.length} tests found guilty, fixes await your signature`;
  if (hung > 0) return `Jury hangs after a ${h.toFixed(1)}-hour sitting`;
  if (needsHuman > 0) return `Court stumped: a human is needed`;
  if (failedAttempts > 0) return `Repairs failed overnight, nobody merged`;
  if (trials.length > 0) return `Cases heard, no repairs needed`;
  return `Quiet night: no cases filed`;
}

export interface ReportParts {
  readonly md: string;
  readonly front: ReportFront;
  /** The markdown lines after the headline: the HTML body is rendered from these, so both files hold the same facts. */
  readonly body: readonly string[];
}

export function buildReportParts(runsRoot: string, runId: string): ReportParts {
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

  const hung = trials.filter((t) => t.verdict.verdict === "hung jury");
  const needsHuman = trials.filter((t) => t.verdict.verdict === "needs human");
  const failedAttempts = ev.filter((e) => e.event === "attempt.failed");

  const L: string[] = [];
  L.push(`# THE NIGHT COURT TIMES`, "", `*Run ${runId}${meta.model ? ` · model ${meta.model}` : ""} · status: ${meta.status}*`, "");
  const headlineText = headline(fixes, trials, hung.length, needsHuman.length, failedAttempts.length, s.actualHours);
  L.push(`## ${headlineText}`, "");
  const bodyStart = L.length;

  // NEEDS YOUR ATTENTION
  L.push("## NEEDS YOUR ATTENTION", "");
  const attention: string[] = [];
  let openPrs = 0;
  for (const f of fixes) {
    for (const k of Object.keys(f.steps).sort((a, b) => a.localeCompare(b))) {
      const m = /^a(\d+)\.pr$/.exec(k);
      if (m && f.status !== "merged") {
        const pr = f.steps[k] as { number: number; url: string };
        const cause = f.status === "awaiting human merge" ? waitCause(f) : undefined;
        openPrs++;
        const link = `[PR #${pr.number}](${pr.url})`;
        const why = f.status === "awaiting human merge" ? (cause ? `waiting for you because ${cause}.` : "waiting for you to merge.") : `${f.status}${f.statusReason ? `: ${clip(f.statusReason).replace(/\.$/, "")}` : ""}.`;
        attention.push(`- ${link} — ${why}`);
      }
    }
    if (f.status === "needs human") attention.push(`- Case "${f.testName}" needs a human: ${f.statusReason ?? "no reason saved"}`);
  }
  for (const t of hung) attention.push(`- Hung jury: "${t.testName}" — ${t.verdict.reason}`);
  for (const t of needsHuman) attention.push(`- Needs human: "${t.testName}" — ${t.verdict.reason}`);
  L.push(...(attention.length > 0 ? attention : ["- Nothing: no open pull request, hung jury or needs-human case in this run's files."]), "");

  // numbers
  L.push("## The night in numbers", "");
  L.push(`- Start: ${when(s.start)}`, `- End (last log event): ${when(s.end)}`, `- Hours: ${s.actualHours} (planned ${s.plannedHours})`);
  L.push(`- Longest gap between log events: ${dur(s.longestGapMs)} from ${when(s.longestGap.from)} to ${when(s.longestGap.to)}`);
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
        `Judge: ${judge ? (judge.passed ? `passed${judge.reruns ? ` (${judge.reruns.passes}/${judge.reruns.runs} reruns)` : ""}` : `failed (${judge.reasons.map((r) => clip(r)).join("; ")})`) : "not reached"}`,
        `SonarQube gate: ${sonar ? `${sonar.status}, ${sonar.issues.length} new issue(s)` : "not reached"}`,
        `PR: ${pr ? `[PR #${pr.number}](${pr.url})` : "none"}`
      ];
      L.push(`- Attempt ${n}: ${parts.join(" · ")}`);
    }
    L.push(`- Merged or waiting: ${f.status === "merged" ? "merged" : f.status === "awaiting human merge" ? `waiting for you${waitCause(f) ? ` because ${waitCause(f)}` : ""}` : f.status}`, "");
  }

  // what went wrong
  L.push("## WHAT WENT WRONG", "");
  const wrong: string[] = [];
  if (s.actualHours < s.plannedHours) {
    const shortMin = Math.round((s.plannedHours - s.actualHours) * 60);
    const activity = ev.filter((e) => COURT_OR_FIX.test(e.event) && typeof e.ts === "string");
    const last = activity[activity.length - 1];
    wrong.push(`- Night ran ${s.actualHours} h of wall-clock time (start to last log event), ${shortMin} min below the ${s.plannedHours} h planned. ${last ? `Last court or fix activity: ${last.event} at ${when(str(last.ts))}.` : "Detective only: no court or fix activity."}`);
  }
  for (const e of failedAttempts) wrong.push(`- Failed attempt ${str(e.attempt)} on ${str(e.case)}: ${clip(str(e.reason))}, at ${when(str(e.ts))}`);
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
    wrong.push(`- ${label}: ${hits.length}× (first at ${when(str(first.ts))}${detail ? `: ${clip(str(detail))}` : ""})`);
  }
  const quotaHits = ev.filter((e) => e.event === "model.call.failed" && /429|quota|rate.?limit/i.test(str(e.error))).length;
  if (quotaHits > 0) wrong.push(`- Quota / rate limit errors among failed AI calls: ${quotaHits}`);
  for (const f of fixes) {
    for (const k of Object.keys(f.steps).sort((a, b) => a.localeCompare(b))) {
      if (!/^a\d+\.surgeon$/.test(k)) continue;
      const sg = f.steps[k] as { resultFile?: string; exitCode: number };
      const r = sg.resultFile && existsSync(sg.resultFile) ? readJson<TirionResult>(sg.resultFile) : readJson<TirionResult>(join(fixDir, f.slug, `${k.split(".")[0]}.tirion-result.json`));
      const denied = (r?.permissions?.denied ?? 0) + (r?.tools?.denials ?? 0);
      if (denied > 0) wrong.push(`- Refused commands in ${k.split(".")[0]} on ${f.slug}: ${denied} (from ${k.split(".")[0]}.tirion-result.json)${r?.error ? `; ${clip(r.error)}` : ""}`);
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
  const subhead = `${count("round.finished")} rounds, ${s.totalRuns} test runs, ${trials.length} case${trials.length === 1 ? "" : "s"} heard; ${openPrs} open pull request${openPrs === 1 ? "" : "s"}, ${hung.length} hung jury, ${needsHuman.length} needs human.`;
  const front: ReportFront = {
    runId,
    date: new Date(s.start).toLocaleDateString("en-GB", { dateStyle: "full", timeZone: "Asia/Kolkata" }) + " (IST)",
    dateSmall: new Date(s.start).toLocaleDateString("en-GB", { dateStyle: "full", timeZone: "UTC" }) + " UTC",
    edition: "Morning edition",
    month: Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", month: "numeric" }).format(new Date(s.start))),
    status: meta.status,
    ...(meta.model ? { model: meta.model } : {}),
    headline: headlineText,
    subhead
  };
  return { md: L.join("\n"), front, body: L.slice(bodyStart) };
}

export function buildReport(runsRoot: string, runId: string): string {
  return buildReportParts(runsRoot, runId).md;
}

export function buildReportHtml(runsRoot: string, runId: string): string {
  const p = buildReportParts(runsRoot, runId);
  return renderHtml(p.front, p.body);
}

/** Copies the run's HTML report to <docsDir>/morning-report/index.html (GitHub Pages). */
export function publishReport(runsRoot: string, runId: string, docsDir: string): string {
  const out = join(docsDir, "morning-report", "index.html");
  mkdirSync(dirname(out), { recursive: true });
  copyFileSync(join(runPaths(runsRoot, runId).dir, "morning-report.html"), out);
  return out;
}

export function writeReport(runsRoot: string, runId: string): string {
  const parts = buildReportParts(runsRoot, runId);
  const dir = runPaths(runsRoot, runId).dir;
  const file = join(dir, "morning-report.md");
  writeFileSync(file, parts.md);
  writeFileSync(join(dir, "morning-report.html"), renderHtml(parts.front, parts.body));
  return file;
}
