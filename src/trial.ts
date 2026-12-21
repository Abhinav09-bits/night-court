import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentWorkflowStreamEvent, JsonObject, ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { AGENT_IDS, parseArgument, parseRebuttal, type Argument, type Condition, type Parsed, type Rebuttal } from "./agents.ts";
import { buildCases, slugOf, summaryForAI, writeCase, type FlakyCase } from "./case.ts";
import { runRepair, runDebate } from "./debate.ts";
import { runFileOnce } from "./detective.ts";
import { atomicWriteJson, readJson, redact, RunLog, runPaths } from "./store.ts";
import { decide, type Rerun, type Verdict } from "./verdict.ts";

export const DEFAULT_MAX_AI_CALLS = 10;

const sha = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 24);

export interface PersistOptions {
  /** The case's trial folder; finished calls are saved under `<dir>/calls/`. */
  readonly dir: string;
  readonly log: RunLog;
  /** Most real AI calls this case may ever make, counted from the files on disk, so a crash does not reset it. */
  readonly maxCalls: number;
}

/**
 * Wraps a model provider at omega's provider seam. A finished call is saved atomically before it is returned;
 * the same request later is answered from disk and never sent again, even after a crash.
 */
export function persistentProvider(inner: ModelProvider, o: PersistOptions): ModelProvider {
  const callsDir = join(o.dir, "calls");
  mkdirSync(callsDir, { recursive: true });
  const wrapper = {
    id: inner.id,
    supports: inner.supports,
    ...(inner.capabilities ? { capabilities: inner.capabilities } : {}),
    ...(inner.limits ? { limits: inner.limits } : {}),
    ...(inner.billing ? { billing: inner.billing } : {}),
    ...(inner.requestModel ? { requestModel: inner.requestModel } : {}),
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const agentId = String(request.agent.id);
      const file = join(callsDir, `${sha({ agentId, messages: request.messages })}.json`);
      const saved = readJson<{ content?: unknown; usage?: ModelResponse["usage"] }>(file);
      if (saved && saved.content !== undefined) {
        o.log.append({ event: "model.call.cached", agentId });
        return { content: saved.content as string, ...(saved.usage ? { usage: saved.usage } : {}) };
      }
      const made = readdirSync(callsDir).filter((n) => n.endsWith(".json")).length;
      if (made >= o.maxCalls) {
        o.log.append({ event: "model.call.refused", agentId, reason: "per-case AI call cap reached", cap: o.maxCalls });
        throw new Error(`AI call cap reached (${o.maxCalls}) for this case`);
      }
      const t0 = performance.now();
      o.log.append({ event: "model.call.started", agentId, model: inner.id, callNumber: made + 1, cap: o.maxCalls });
      let res: ModelResponse;
      try {
        res = await inner.generate(request);
      } catch (e) {
        o.log.append({ event: "model.call.failed", agentId, durationMs: Math.round(performance.now() - t0), error: redact(e instanceof Error ? e.message : String(e)).slice(0, 500) });
        throw e;
      }
      atomicWriteJson(file, { agentId, savedAt: new Date().toISOString(), content: res.content, ...(res.usage ? { usage: res.usage } : {}) });
      o.log.append({ event: "model.call.finished", agentId, durationMs: Math.round(performance.now() - t0), ...(res.usage ? { usage: res.usage as unknown as JsonObject } : {}) });
      return res;
    }
  };
  return wrapper as ModelProvider;
}

export interface TrialResult {
  readonly testName: string;
  readonly slug: string;
  readonly turns: Record<string, string>;
  readonly parseProblems: readonly string[];
  readonly verdict: Verdict;
}

export interface TrialOptions {
  readonly cwd: string;
  readonly runsRoot: string;
  readonly runId: string;
  readonly provider: ModelProvider;
  /** Case filter: lower-case substring of the test name. Default "invoice date". */
  readonly test?: string;
  readonly maxCalls?: number;
  /** Exactly one case, by slug. Overrides `test`. */
  readonly only?: string;
  /** Shared log (a night run keeps one). Default: the trial's own log. */
  readonly log?: RunLog;
  /** Test seam: how the case's test is rerun under a condition. Defaults to the real detective. */
  readonly rerun?: (c: FlakyCase) => Rerun;
}

/** Real rerun: the detective runs the case's file under the condition, with a scrubbed environment. Cached per condition. */
export function detectiveRerun(cwd: string, dir: string, log: RunLog, c: FlakyCase): Rerun {
  return async (cond: Condition, index: number) => {
    const file = join(dir, "reruns", `${sha({ cond, index })}.json`);
    const saved = readJson<{ failed: boolean }>(file);
    if (saved) {
      log.append({ event: "rerun.cached", condition: cond as unknown as JsonObject, index, failed: saved.failed });
      return saved.failed;
    }
    const conditions = { tz: cond.tz, seed: 1, delayMs: cond.delayMs, shuffleSeed: cond.shuffleSeed ?? 1000 + index };
    log.append({ event: "rerun.started", condition: conditions, index });
    const rec = await runFileOnce(cwd, c.file, index, conditions);
    const t = rec.tests.find((x) => x.name === c.testName);
    if (!t) throw new Error(`rerun produced no result for "${c.testName}"`);
    const failed = t.status === "failed";
    atomicWriteJson(file, { condition: cond, index, failed, savedAt: new Date().toISOString() });
    log.append({ event: "rerun.finished", condition: conditions, index, failed, durationMs: rec.durationMs });
    return failed;
  };
}

async function parsedTurn<T>(
  provider: ModelProvider, log: RunLog, nodeId: string, raw: string, parse: (t: string) => Parsed<T>, problems: string[], turns: Record<string, string>
): Promise<T | undefined> {
  let p = parse(raw);
  if (p.ok) return p.value;
  log.append({ event: "turn.invalid", agent: nodeId, problem: p.error });
  try {
    const fixed = await runRepair(provider, nodeId, raw, p.error);
    turns[`${nodeId}-repair`] = fixed;
    p = parse(fixed);
    log.append({ event: p.ok ? "turn.repaired" : "turn.repair_failed", agent: nodeId, ...(p.ok ? {} : { problem: p.error }) });
  } catch (e) {
    log.append({ event: "turn.repair_failed", agent: nodeId, problem: redact(e instanceof Error ? e.message : String(e)).slice(0, 300) });
  }
  if (p.ok) return p.value;
  problems.push(`${nodeId}: ${p.error}`);
  return undefined;
}

export async function runTrial(o: TrialOptions): Promise<TrialResult[]> {
  const paths = runPaths(o.runsRoot, o.runId);
  const trialDir = join(paths.dir, "trial");
  const log = o.log ?? new RunLog(join(trialDir, "log.jsonl")); // never the finished run's own log.jsonl
  const wanted = o.only ?? (o.test ?? "invoice date").toLowerCase();
  log.append({ event: "trial.started", runId: o.runId, model: o.provider.id, filter: wanted, maxCalls: o.maxCalls ?? DEFAULT_MAX_AI_CALLS });
  const cases = buildCases(o.runsRoot, o.runId, o.cwd).filter((c) => (o.only ? c.slug === o.only : c.testName.toLowerCase().includes(wanted)));
  if (cases.length === 0) throw new Error(`no flaky test matches "${wanted}"`);
  const results: TrialResult[] = [];
  for (const built of cases) {
    const dir = join(trialDir, slugOf(built.testName));
    // A trial cut off part way keeps the case it started with: newer batches would change the prompts and repeat finished AI calls.
    const started = existsSync(join(dir, "calls")) && !existsSync(join(dir, "result.json"));
    const c = (started ? readJson<FlakyCase>(join(trialDir, "cases", `${built.slug}.json`)) : undefined) ?? built;
    writeCase(o.runsRoot, c);
    log.append({ event: "case.built", test: c.testName, runs: c.totals.runs, failures: c.totals.failures, batches: Object.keys(c.batchIndex).length });
    const provider = persistentProvider(o.provider, { dir, log, maxCalls: o.maxCalls ?? DEFAULT_MAX_AI_CALLS });
    let prev: string | undefined;
    const onEvent = (e: AgentWorkflowStreamEvent): void => {
      if (!e.nodeId || e.nodeKind !== "agent") return;
      if (e.kind === "workflow.step.started") {
        if (prev) log.append({ event: "handoff", from: prev, to: e.nodeId, eventTime: e.timestamp });
        log.append({ event: "agent.turn.started", agent: e.nodeId, eventTime: e.timestamp });
      } else if (e.kind === "workflow.step.finished") {
        prev = e.nodeId;
        log.append({ event: "agent.turn.finished", agent: e.nodeId, eventTime: e.timestamp });
      } else if (e.kind === "workflow.step.failed") {
        log.append({ event: "agent.turn.failed", agent: e.nodeId, error: redact(e.error ?? "unknown").slice(0, 300) });
      }
    };
    const turns = await runDebate(provider, slugOf(c.testName), summaryForAI(c) as JsonObject, { onEvent });
    const problems: string[] = [];
    const po = await parsedTurn<Argument>(provider, log, AGENT_IDS.prosecutorOpening, turns[AGENT_IDS.prosecutorOpening] as string, parseArgument, problems, turns);
    const dop = await parsedTurn<Argument>(provider, log, AGENT_IDS.defenderOpening, turns[AGENT_IDS.defenderOpening] as string, parseArgument, problems, turns);
    const pr = await parsedTurn<Rebuttal>(provider, log, AGENT_IDS.prosecutorRebuttal, turns[AGENT_IDS.prosecutorRebuttal] as string, parseRebuttal, problems, turns);
    const dr = await parsedTurn<Rebuttal>(provider, log, AGENT_IDS.defenderRebuttal, turns[AGENT_IDS.defenderRebuttal] as string, parseRebuttal, problems, turns);
    const rerun = o.rerun ? o.rerun(c) : detectiveRerun(o.cwd, dir, log, c);
    const verdict = await decide(
      o.cwd, c,
      { side: "prosecutor", argument: pr?.revised ?? po, concede: pr?.concede ?? false },
      { side: "defender", argument: dr?.revised ?? dop, concede: dr?.concede ?? false },
      rerun
    );
    const result: TrialResult = { testName: c.testName, slug: c.slug, turns, parseProblems: problems, verdict };
    atomicWriteJson(join(dir, "result.json"), { ...result, finishedAt: new Date().toISOString() });
    log.append({ event: "verdict", test: c.testName, verdict: verdict.verdict, reason: verdict.reason });
    results.push(result);
  }
  log.append({ event: "trial.finished", cases: results.length });
  return results;
}

export function trialDirExists(runsRoot: string, runId: string): boolean {
  return existsSync(join(runPaths(runsRoot, runId).dir, "trial"));
}
