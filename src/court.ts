import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStreamEvent
} from "@future-agi/omega-core";
import { runBatch, type BatchResult } from "./detective.ts";
import { atomicWriteJson, batchId, readJson, RunLog, runPaths, type RunPaths } from "./store.ts";

export interface RunMeta {
  readonly runId: string;
  readonly startedAt: string;
  readonly deadlineAt: string;
  readonly hours: number;
  readonly files: readonly string[];
  round: number;
  status: "running" | "done";
  /** A night run is resumed by `night:resume`, never by `court:resume`. */
  readonly kind?: "night";
  /** The night run's model, so a resume uses the same one. */
  readonly model?: string;
}

export interface CheckpointFile {
  readonly runId: string;
  readonly round: number;
  readonly workflowId: string;
  readonly savedAt: string;
  readonly checkpoint: AgentWorkflowCheckpoint;
}

export interface CourtOptions {
  readonly cwd: string;
  readonly runsRoot: string;
}

/** Discover test files. Only the tests directory is listed; no other demo-app file is opened. */
export function discoverTestFiles(cwd: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of readdirSync(join(cwd, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".test.ts")) out.push(p);
    }
  };
  walk("demo-app/tests");
  return out.sort((a, b) => a.localeCompare(b));
}

export function roundWorkflow(runId: string, round: number, files: readonly string[]): AgentWorkflow {
  const nodes = files.map((file, i) => ({
    id: batchId(runId, round, file.split("/").pop() ?? file, i),
    kind: "tool" as const,
    config: { tool: "run_batch", arguments: { runId, round, batchIndex: i, file } }
  }));
  return {
    id: `${runId}.r${String(round).padStart(3, "0")}`,
    name: `Night Court round ${round}`,
    entryNodeIds: nodes[0] ? [nodes[0].id] : [],
    nodes,
    edges: nodes.slice(1).map((n, i) => ({ id: `e${i}`, source: nodes[i]?.id ?? "", target: n.id, kind: "next" as const }))
  };
}

function validBatch(path: string, id: string): BatchResult | undefined {
  const r = readJson<BatchResult>(path);
  return r && r.batchId === id && Array.isArray(r.runs) && r.runs.length > 0 ? r : undefined;
}

function makeRunner(opts: CourtOptions, paths: RunPaths, log: RunLog, runId: string, getRound: () => number): AgentWorkflowRunner {
  const tools = new ToolRegistry().register({
    name: "run_batch",
    description: "Run one batch of detective runs for one test file and save the result atomically.",
    inputSchema: { type: "object" },
    annotations: { idempotent: true },
    async execute(input) {
      const round = Number(input["round"]);
      const batchIndex = Number(input["batchIndex"]);
      const file = String(input["file"]);
      const id = batchId(runId, round, file.split("/").pop() ?? file, batchIndex);
      const resultPath = paths.batch(id);
      const existing = validBatch(resultPath, id);
      if (existing) {
        log.append({ event: "batch.skipped", batchId: id, round, file, reason: "valid result already on disk" });
        return { batchId: id, skipped: true, runs: existing.runs.length, failedRuns: 0 };
      }
      log.append({ event: "batch.started", batchId: id, round, file });
      const result = await runBatch(opts.cwd, id, round, batchIndex, file);
      atomicWriteJson(resultPath, result); // saved before it is logged as completed
      const failures = result.runs.filter((r) => r.exitCode !== 0).length;
      log.append({ event: "batch.completed", batchId: id, round, file, runs: result.runs.length, failedRuns: failures });
      return { batchId: id, skipped: false, runs: result.runs.length, failedRuns: failures };
    }
  });
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    journal: false,
    durability: "sync",
    onEvent: (e: AgentWorkflowStreamEvent) => {
      if (e.kind === "workflow.checkpointed" && e.checkpoint && (e.path === undefined || e.path.length === 0)) {
        const file: CheckpointFile = {
          runId,
          round: getRound(),
          workflowId: e.workflowId,
          savedAt: new Date().toISOString(),
          checkpoint: e.checkpoint
        };
        atomicWriteJson(paths.checkpoint, file);
        log.append({ event: "workflow.checkpointed", round: getRound(), checkpointId: e.checkpoint.id, phase: e.checkpoint.phase, superstep: e.checkpoint.superstep });
      } else if (e.kind === "workflow.failed") {
        log.append({ event: "workflow.failed", round: getRound(), error: e.error ?? "unknown" });
      }
    }
  });
}

/**
 * The --hours limit, counted on the monotonic clock: a jump of the wall clock neither ends the run early nor extends it.
 */
export function hoursLimit(remainingMs: number, now: () => number = () => performance.now()): () => boolean {
  const stopAt = now() + remainingMs;
  return () => now() >= stopAt;
}

/** One Detective round. With `resume`, an unfinished round continues from its saved checkpoint. */
export async function runRound(opts: CourtOptions, meta: RunMeta, paths: RunPaths, log: RunLog, resume: boolean): Promise<void> {
  const runner = makeRunner(opts, paths, log, meta.runId, () => meta.round);
  const saved = resume ? readJson<CheckpointFile>(paths.checkpoint) : undefined;
  const cp = saved && saved.round === meta.round && saved.checkpoint.phase !== "finished" ? saved : undefined;
  const workflow = roundWorkflow(meta.runId, meta.round, meta.files);
  log.append({ event: cp ? "round.resumed" : "round.started", round: meta.round, workflowId: workflow.id, fromCheckpoint: cp?.checkpoint.id ?? null });
  const out = cp
    ? await runner.resume(workflow, { input: {} }, { checkpoint: cp.checkpoint, runId: cp.runId })
    : await runner.run(workflow, { input: {} });
  log.append({ event: "round.finished", round: meta.round, status: out.status, supersteps: out.supersteps });
  if (out.status !== "succeeded") throw new Error(`round ${meta.round} ended ${out.status}`);
  meta.round += 1;
}

async function runRounds(opts: CourtOptions, meta: RunMeta, paths: RunPaths, log: RunLog, resume: boolean, limitReached: () => boolean): Promise<RunMeta> {
  for (let first = resume; ; first = false) {
    await runRound(opts, meta, paths, log, first);
    const done = limitReached();
    meta.status = done ? "done" : "running";
    atomicWriteJson(paths.meta, meta);
    if (done) break;
  }
  log.append({ event: "run.finished", rounds: meta.round });
  return meta;
}

export function newRunId(now = new Date()): string {
  return `run-${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
}

export async function startCourt(opts: CourtOptions, args: { hours: number; files?: readonly string[]; runId?: string }): Promise<RunMeta> {
  const runId = args.runId ?? newRunId();
  const paths = runPaths(opts.runsRoot, runId);
  const log = new RunLog(paths.log);
  const limitReached = hoursLimit(args.hours * 3_600_000);
  const now = Date.now();
  const meta: RunMeta = {
    runId,
    startedAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + args.hours * 3_600_000).toISOString(),
    hours: args.hours,
    files: args.files ?? discoverTestFiles(opts.cwd),
    round: 0,
    status: "running"
  };
  atomicWriteJson(paths.meta, meta);
  log.append({ event: "run.started", hours: args.hours, deadlineAt: meta.deadlineAt, files: meta.files });
  return runRounds(opts, meta, paths, log, false, limitReached);
}

/** Newest unfinished run under runsRoot, or undefined. */
export function findUnfinishedRun(runsRoot: string): string | undefined {
  if (!existsSync(runsRoot)) return undefined;
  const ids = readdirSync(runsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();
  return ids.find((id) => {
    const m = readJson<RunMeta>(runPaths(runsRoot, id).meta);
    return m?.status === "running" && m.kind !== "night";
  });
}

export async function resumeCourt(opts: CourtOptions, runId?: string): Promise<RunMeta | undefined> {
  const id = runId ?? findUnfinishedRun(opts.runsRoot);
  if (!id) return undefined;
  const paths = runPaths(opts.runsRoot, id);
  const meta = readJson<RunMeta>(paths.meta);
  if (!meta) throw new Error(`no readable meta.json for ${id}`);
  if (meta.status === "done") return meta;
  const log = new RunLog(paths.log);
  log.append({ event: "run.resumed", round: meta.round, deadlineAt: meta.deadlineAt });
  // A new process has no monotonic reading from the old one, so the time left is read from the saved deadline once,
  // never more than the run's full length. From here on only the monotonic clock counts.
  const left = Math.min(meta.hours * 3_600_000, Math.max(0, Date.parse(meta.deadlineAt) - Date.now()));
  return runRounds(opts, meta, paths, log, true, hoursLimit(left));
}
