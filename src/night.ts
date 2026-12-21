import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { buildCases } from "./case.ts";
import { discoverTestFiles, hoursLimit, newRunId, runRound, type CourtOptions, type RunMeta } from "./court.ts";
import { runFix, savedTrial, type CaseRunner } from "./fix.ts";
import { fixPaths, type CaseFix } from "./fix-state.ts";
import { atomicWriteJson, readJson, RunLog, runPaths, type RunPaths } from "./store.ts";
import { runTrial, type TrialOptions } from "./trial.ts";

export interface NightOptions extends CourtOptions {
  /** Called per trial, so a missing key or an outage fails that task only. */
  readonly provider: () => ModelProvider;
  /** The fix loop for one case. Called per case, for the same reason. */
  readonly fixer: () => CaseRunner;
  /** Test seams. */
  readonly detective?: (meta: RunMeta, paths: RunPaths, log: RunLog, resume: boolean) => Promise<void>;
  readonly rerun?: TrialOptions["rerun"];
  readonly maxLoops?: number;
}

async function nightLoop(o: NightOptions, meta: RunMeta, paths: RunPaths, log: RunLog, resume: boolean, limitReached: () => boolean): Promise<RunMeta> {
  const detective = o.detective ?? (async (m, p, l, r) => runRound(o, m, p, l, r));
  const trialDir = join(paths.dir, "trial");
  const casesDir = join(trialDir, "cases");
  let first = resume;
  for (let loop = 0; !limitReached() && loop < (o.maxLoops ?? Number.POSITIVE_INFINITY); loop++) {
    await detective(meta, paths, log, first);
    first = false;
    atomicWriteJson(paths.meta, meta);

    for (const c of buildCases(o.runsRoot, meta.runId, o.cwd)) {
      if (limitReached()) break;
      if (savedTrial(trialDir, c.slug)) continue;
      await runTrial({ cwd: o.cwd, runsRoot: o.runsRoot, runId: meta.runId, only: c.slug, log, provider: o.provider(), ...(o.rerun ? { rerun: o.rerun } : {}) });
    }

    const slugs = existsSync(casesDir) ? readdirSync(casesDir).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).sort() : [];
    for (const slug of slugs) {
      if (limitReached()) break;
      const trial = savedTrial(trialDir, slug);
      if (!trial || trial.verdict.verdict === "needs human") continue;
      const state = readJson<CaseFix>(fixPaths(o.runsRoot, meta.runId).state(slug));
      if (state && state.status !== "running") continue;
      await runFix({ cwd: o.cwd, runsRoot: o.runsRoot, runId: meta.runId, only: slug, log }, o.fixer());
    }
  }
  meta.status = "done";
  atomicWriteJson(paths.meta, meta);
  log.append({ event: "night.finished", runId: meta.runId, rounds: meta.round });
  return meta;
}

export async function startNight(o: NightOptions, args: { hours: number; runId?: string; files?: readonly string[] }): Promise<RunMeta> {
  const limitReached = hoursLimit(args.hours * 3_600_000);
  const runId = args.runId ?? newRunId();
  const paths = runPaths(o.runsRoot, runId);
  if (existsSync(paths.meta)) throw new Error(`run ${runId} already exists: use night:resume`);
  const log = new RunLog(paths.log);
  const now = Date.now();
  const meta: RunMeta = {
    runId,
    kind: "night",
    startedAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + args.hours * 3_600_000).toISOString(),
    hours: args.hours,
    files: args.files ?? discoverTestFiles(o.cwd),
    round: 0,
    status: "running"
  };
  atomicWriteJson(paths.meta, meta);
  log.append({ event: "night.started", runId, hours: args.hours, deadlineAt: meta.deadlineAt, files: meta.files });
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
  const left = Math.min(meta.hours * 3_600_000, Math.max(0, Date.parse(meta.deadlineAt) - Date.now()));
  const log = new RunLog(paths.log);
  log.append({ event: "night.resumed", runId: id, round: meta.round, deadlineAt: meta.deadlineAt, msLeft: left });
  return nightLoop(o, meta, paths, log, true, hoursLimit(left));
}
