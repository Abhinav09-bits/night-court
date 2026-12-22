import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { buildCases } from "./case.ts";
import { discoverTestFiles, hoursLimit, newRunId, runRound, type CourtOptions, type RunMeta } from "./court.ts";
import { runFix, savedTrial, type CaseRunner } from "./fix.ts";
import { fixPaths, type CaseFix } from "./fix-state.ts";
import { atomicWriteJson, readJson, redact, RunLog, runPaths, type RunPaths } from "./store.ts";
import { runTrial, type TrialOptions } from "./trial.ts";

export interface NightOptions extends CourtOptions {
  /** Called per trial, so a missing key or an outage fails that task only. */
  readonly provider: (model?: string) => ModelProvider;
  /** The fix loop for one case. Called per case, for the same reason. */
  readonly fixer: (model?: string) => CaseRunner;
  /** Wall-clock time until which the model's quota is spent: no trial is started before it. */
  readonly quotaBlockedUntil?: (model?: string) => number | undefined;
  /** Test seams. */
  readonly detective?: (meta: RunMeta, paths: RunPaths, log: RunLog, resume: boolean) => Promise<void>;
  readonly rerun?: TrialOptions["rerun"];
  readonly maxLoops?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Monotonic milliseconds, for the backoff and the --hours limit. */
  readonly now?: () => number;
  /** Wall-clock milliseconds (Date.now), the second clock the --hours limit must also reach. */
  readonly wallNow?: () => number;
  /** Runs after night.finished is logged (the morning report). A failure is logged, never thrown. */
  readonly onFinished?: (meta: RunMeta, paths: RunPaths, log: RunLog) => void | Promise<void>;
}

/**
 * The --hours limit is reached only when BOTH the monotonic clock and the wall clock have passed it:
 * a suspended machine (WSL) stops the first, a wall-clock step stops the second, and either alone ended a run early.
 */
export function bothClocksLimit(remainingMs: number, mono: () => number, wall: () => number): () => boolean {
  const monoDone = hoursLimit(remainingMs, mono);
  const wallStop = wall() + remainingMs;
  return () => monoDone() && wall() >= wallStop;
}

export const BACKOFF_FIRST_MS = 30_000;
export const BACKOFF_MAX_MS = 10 * 60_000;

/**
 * Runs one piece of work. A failure is logged and that piece waits (30 s, doubling, 10 min at most) while the
 * others carry on. A spent AI call cap never comes back, so that piece is dropped.
 */
export function backoff(log: RunLog, now: () => number) {
  const failed = new Map<string, { count: number; retryAt: number }>();
  return {
    async run(task: string, work: () => Promise<unknown>): Promise<boolean> {
      const f = failed.get(task);
      if (f && now() < f.retryAt) return false;
      try {
        await work();
        failed.delete(task);
      } catch (e) {
        const error = redact(e instanceof Error ? e.message : String(e)).slice(0, 500);
        const count = (f?.count ?? 0) + 1;
        if (/AI call cap reached/i.test(error)) {
          failed.set(task, { count, retryAt: Number.POSITIVE_INFINITY });
          log.append({ event: "night.task_gave_up", task, error });
        } else {
          const waitMs = Math.min(BACKOFF_FIRST_MS * 2 ** (count - 1), BACKOFF_MAX_MS);
          failed.set(task, { count, retryAt: now() + waitMs });
          log.append({ event: "night.task_failed", task, failures: count, waitMs, error });
        }
      }
      return true;
    },
    /** How long until the named task may run again; 0 if it is not waiting. */
    waitFor: (task: string): number => Math.max(0, (failed.get(task)?.retryAt ?? 0) - now())
  };
}

async function nightLoop(o: NightOptions, meta: RunMeta, paths: RunPaths, log: RunLog, resume: boolean, limitReached: () => boolean): Promise<RunMeta> {
  const mono = o.now ?? (() => performance.now());
  const wall = o.wallNow ?? (() => Date.now());
  const monoStart = mono();
  const detective = o.detective ?? (async (m, p, l, r) => runRound(o, m, p, l, r));
  const trialDir = join(paths.dir, "trial");
  const casesDir = join(trialDir, "cases");
  let first = resume;
  let pausedUntil: number | undefined;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tasks = backoff(log, mono);
  for (let loop = 0; !limitReached() && loop < (o.maxLoops ?? Number.POSITIVE_INFINITY); loop++) {
    let worked = await tasks.run("detective", async () => {
      const resumeRound = first;
      first = false;
      await detective(meta, paths, log, resumeRound);
      atomicWriteJson(paths.meta, meta);
    });

    await tasks.run("cases", async () => {
      for (const c of buildCases(o.runsRoot, meta.runId, o.cwd)) {
        if (limitReached()) break;
        if (savedTrial(trialDir, c.slug)) continue;
        const until = o.quotaBlockedUntil?.(meta.model);
        if (until !== undefined) {
          if (until !== pausedUntil) log.append({ event: "night.trials_paused", until: new Date(until).toISOString(), reason: "model quota spent" });
          pausedUntil = until;
          break;
        }
        const ran = await tasks.run(`trial:${c.slug}`, () =>
          runTrial({ cwd: o.cwd, runsRoot: o.runsRoot, runId: meta.runId, only: c.slug, log, provider: o.provider(meta.model), ...(o.rerun ? { rerun: o.rerun } : {}) })
        );
        worked ||= ran;
      }
    });

    const slugs = existsSync(casesDir) ? readdirSync(casesDir).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).sort() : [];
    for (const slug of slugs) {
      if (limitReached()) break;
      const trial = savedTrial(trialDir, slug);
      if (!trial || trial.verdict.verdict === "needs human") continue;
      const state = readJson<CaseFix>(fixPaths(o.runsRoot, meta.runId).state(slug));
      if (state && state.status !== "running") continue;
      const ran = await tasks.run(`fix:${slug}`, () => runFix({ cwd: o.cwd, runsRoot: o.runsRoot, runId: meta.runId, only: slug, log }, o.fixer(meta.model)));
      worked ||= ran;
    }

    // Everything is waiting out a failure: sleep a little instead of spinning.
    if (!worked && !limitReached()) await sleep(Math.min(Math.max(tasks.waitFor("detective"), 1000), BACKOFF_FIRST_MS));
  }
  meta.status = "done";
  atomicWriteJson(paths.meta, meta);
  const monoMs = Math.round(mono() - monoStart);
  const wallMs = Math.round(wall() - Date.parse(meta.startedAt));
  log.append({
    event: "night.finished", runId: meta.runId, rounds: meta.round, hours: meta.hours,
    // monoMs counts this process only (performance.now restarts on resume); wallMs counts from startedAt
    monoMs, wallMs, monoHours: Number((monoMs / 3_600_000).toFixed(4)), wallHours: Number((wallMs / 3_600_000).toFixed(4))
  });
  if (o.onFinished) {
    try {
      await o.onFinished(meta, paths, log);
    } catch (e) {
      log.append({ event: "report.failed", error: redact(e instanceof Error ? e.message : String(e)).slice(0, 500) });
    }
  }
  return meta;
}

export async function startNight(o: NightOptions, args: { hours: number; runId?: string; files?: readonly string[]; model?: string }): Promise<RunMeta> {
  const limitReached = bothClocksLimit(args.hours * 3_600_000, o.now ?? (() => performance.now()), o.wallNow ?? (() => Date.now()));
  const runId = args.runId ?? newRunId();
  const paths = runPaths(o.runsRoot, runId);
  if (existsSync(paths.meta)) throw new Error(`run ${runId} already exists: use night:resume`);
  const log = new RunLog(paths.log);
  const now = (o.wallNow ?? (() => Date.now()))();
  const meta: RunMeta = {
    runId,
    kind: "night",
    startedAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + args.hours * 3_600_000).toISOString(),
    hours: args.hours,
    files: args.files ?? discoverTestFiles(o.cwd),
    round: 0,
    status: "running",
    ...(args.model ? { model: args.model } : {})
  };
  atomicWriteJson(paths.meta, meta);
  log.append({ event: "night.started", runId, hours: args.hours, deadlineAt: meta.deadlineAt, files: meta.files, model: meta.model ?? null });
  return nightLoop(o, meta, paths, log, false, limitReached);
}

export function findUnfinishedNight(runsRoot: string): string | undefined {
  if (!existsSync(runsRoot)) return undefined;
  return readdirSync(runsRoot)
    .sort()
    .reverse()
    .find((id) => {
      const m = readJson<RunMeta>(runPaths(runsRoot, id).meta);
      return m?.kind === "night" && m.status === "running";
    });
}

/** Continue the same run folder, log and deadline. */
export async function resumeNight(o: NightOptions, runId?: string): Promise<RunMeta | undefined> {
  const id = runId ?? findUnfinishedNight(o.runsRoot);
  if (!id) return undefined;
  const paths = runPaths(o.runsRoot, id);
  const meta = readJson<RunMeta>(paths.meta);
  if (meta?.kind !== "night") throw new Error(`${id} is not a night run`);
  if (meta.status === "done") return meta;
  // The time left is read from the saved deadline once; after that only the monotonic clock counts.
  const left = Math.min(meta.hours * 3_600_000, Math.max(0, Date.parse(meta.deadlineAt) - (o.wallNow ?? (() => Date.now()))()));
  const log = new RunLog(paths.log);
  log.append({ event: "night.resumed", runId: id, round: meta.round, deadlineAt: meta.deadlineAt, msLeft: left });
  return nightLoop(o, meta, paths, log, true, bothClocksLimit(left, o.now ?? (() => performance.now()), o.wallNow ?? (() => Date.now())));
}
