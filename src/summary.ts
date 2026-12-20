import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BatchResult } from "./detective.ts";
import { atomicWriteJson, readJson, runPaths } from "./store.ts";

export interface FailureTally {
  runs: number;
  failures: number;
}

export interface RunSummary {
  readonly runId: string;
  readonly start: string;
  readonly end: string;
  readonly plannedHours: number;
  readonly actualHours: number;
  readonly longestGapMs: number;
  readonly longestGap: { readonly from: string; readonly to: string };
  readonly batchFiles: number;
  readonly batchesCompleted: number;
  readonly uniqueBatchesCompleted: number;
  readonly duplicateBatches: readonly { batchId: string; completions: number }[];
  readonly invalidBatchFiles: readonly string[];
  readonly totalRuns: number;
  readonly failuresByTest: Record<string, FailureTally>;
  readonly failuresByCondition: {
    readonly tz: Record<string, FailureTally>;
    readonly delayMs: Record<string, FailureTally>;
  };
  readonly failuresByTestAndCondition: Record<string, { tz: Record<string, FailureTally>; delayMs: Record<string, FailureTally> }>;
}

function bump(map: Record<string, FailureTally>, key: string, failed: boolean): void {
  const t = (map[key] ??= { runs: 0, failures: 0 });
  t.runs += 1;
  if (failed) t.failures += 1;
}

/** Build the summary only from files already on disk. Batch files are read one at a time. */
export function buildSummary(runsRoot: string, runId: string): RunSummary {
  const paths = runPaths(runsRoot, runId);
  const meta = readJson<{ startedAt: string; hours: number }>(paths.meta);
  if (!meta) throw new Error(`no readable meta.json for ${runId}`);
  if (!existsSync(paths.log)) throw new Error(`no log.jsonl for ${runId}`);

  let first = Number.NaN;
  let last = Number.NaN;
  let prev = Number.NaN;
  let prevTs = "";
  let longest = 0;
  let longestFrom = "";
  let longestTo = "";
  const completions = new Map<string, number>();
  for (const line of readFileSync(paths.log, "utf8").split("\n")) {
    if (!line) continue;
    let e: { ts?: string; event?: string; batchId?: string };
    try {
      e = JSON.parse(line) as typeof e;
    } catch {
      continue;
    }
    const t = e.ts ? Date.parse(e.ts) : Number.NaN;
    if (Number.isNaN(t)) continue;
    if (Number.isNaN(first)) first = t;
    last = t;
    if (!Number.isNaN(prev) && t - prev > longest) {
      longest = t - prev;
      longestFrom = prevTs;
      longestTo = e.ts as string;
    }
    prev = t;
    prevTs = e.ts as string;
    if (e.event === "batch.completed" && e.batchId) completions.set(e.batchId, (completions.get(e.batchId) ?? 0) + 1);
  }

  const failuresByTest: Record<string, FailureTally> = {};
  const byTz: Record<string, FailureTally> = {};
  const byDelay: Record<string, FailureTally> = {};
  const byTestCond: RunSummary["failuresByTestAndCondition"] = {};
  const invalid: string[] = [];
  let files = 0;
  let totalRuns = 0;
  const dir = join(paths.dir, "batches");
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")).sort() : [];
  for (const name of names) {
    files += 1;
    const b = readJson<BatchResult>(join(dir, name));
    if (!b || !Array.isArray(b.runs)) {
      invalid.push(name);
      continue;
    }
    for (const r of b.runs) {
      totalRuns += 1;
      const tz = r.conditions.tz;
      const delay = String(r.conditions.delayMs);
      bump(byTz, tz, r.exitCode !== 0);
      bump(byDelay, delay, r.exitCode !== 0);
      for (const t of r.tests) {
        const failed = t.status === "failed";
        bump(failuresByTest, t.name, failed);
        const tc = (byTestCond[t.name] ??= { tz: {}, delayMs: {} });
        bump(tc.tz, tz, failed);
        bump(tc.delayMs, delay, failed);
      }
    }
  }

  const start = meta.startedAt;
  const end = new Date(last).toISOString();
  return {
    runId,
    start,
    end,
    plannedHours: meta.hours,
    actualHours: Number(((last - Date.parse(start)) / 3_600_000).toFixed(4)),
    longestGapMs: longest,
    longestGap: { from: longestFrom, to: longestTo },
    batchFiles: files,
    batchesCompleted: [...completions.values()].reduce((a, b) => a + b, 0),
    uniqueBatchesCompleted: completions.size,
    duplicateBatches: [...completions].filter(([, n]) => n > 1).map(([batchId, n]) => ({ batchId, completions: n })),
    invalidBatchFiles: invalid,
    totalRuns,
    failuresByTest,
    failuresByCondition: { tz: byTz, delayMs: byDelay },
    failuresByTestAndCondition: byTestCond
  };
}

export function writeSummary(runsRoot: string, runId: string): RunSummary {
  const s = buildSummary(runsRoot, runId);
  atomicWriteJson(join(runPaths(runsRoot, runId).dir, "summary.json"), s);
  return s;
}
