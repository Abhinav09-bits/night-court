import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AgentWorkflowRunner, OmegaRuntime, ToolRegistry, type AgentWorkflow } from "@future-agi/omega-core";
import { tirionBin } from "./bin.ts";
import { cloneEnv } from "./clone.ts";
import { logHandoff, type FixStore } from "./fix-state.ts";
import { redact, type RunLog } from "./store.ts";

export const TIRION_TIMEOUT_SEC = 1200; // 20 minutes per Tirion run
/** Exit code `tirion` uses for "connection lost, safe to run again". */
export const EXIT_CONNECTION_LOST = 75;

export interface TirionRequest {
  readonly cloneDir: string;
  readonly promptFile: string;
  readonly resultFile: string;
  readonly timeoutSec: number;
}

export interface TirionOutcome {
  readonly exitCode: number;
  /** Text Tirion printed on stderr (redacted, trimmed); used only to spot a lost connection. */
  readonly stderr?: string;
  /** Set when the run never started or the outer timeout killed it. */
  readonly spawnError?: string;
}

export type TirionRunner = (req: TirionRequest) => Promise<TirionOutcome>;

/** Exactly the flags `tirion --help` lists. No --allow-network: a request for the network fails the attempt. */
export function tirionArgs(r: TirionRequest): string[] {
  return [
    "--prompt", `@${r.promptFile}`,
    "--format", "result-json",
    "--result-file", r.resultFile,
    "--cd", r.cloneDir,
    "--timeout", String(r.timeoutSec),
    "--prompt-permission-mode", "fail-on-ask"
  ];
}

/** Real Tirion: scrubbed environment, GIT_CONFIG_GLOBAL=/dev/null, and an outer timeout in case --timeout is ignored. */
export const spawnTirion: TirionRunner = (r) =>
  new Promise((resolve) => {
    const child = spawn(tirionBin(), tirionArgs(r), { cwd: r.cloneDir, env: cloneEnv(), stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => {
      err = (err + d.toString()).slice(-4000);
    });
    let killed = false;
    const outer = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, (r.timeoutSec + 60) * 1000);
    child.on("error", (e) => {
      clearTimeout(outer);
      resolve({ exitCode: 1, spawnError: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(outer);
      resolve({ exitCode: killed ? 143 : (code ?? 1), stderr: redact(err), ...(killed ? { spawnError: "outer timeout" } : {}) });
    });
  });

/** Highest-level numeric field whose name mentions cost, searched through Tirion's result JSON. */
export function findCostUsd(v: unknown, depth = 0): number | undefined {
  if (depth > 6 || typeof v !== "object" || v === null) return undefined;
  const entries = Object.entries(v as Record<string, unknown>);
  for (const [k, x] of entries) if (/cost/i.test(k) && typeof x === "number") return x;
  for (const [, x] of entries) {
    const f = findCostUsd(x, depth + 1);
    if (f !== undefined) return f;
  }
  return undefined;
}

/**
 * Tirion's result file has no cost, only a session id. The cost is in that session's metadata
 * (an estimate; on a subscription plan nothing extra is billed).
 */
export function sessionCostUsd(result: unknown, tirionHome: string = join(homedir(), ".tirion")): number | undefined {
  const id = (result as { session_id?: unknown } | null)?.session_id;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) return undefined;
  try {
    const root = join(tirionHome, "workspaces");
    for (const ws of readdirSync(root)) {
      try {
        const meta = JSON.parse(readFileSync(join(root, ws, "state", "sessions", id, "metadata.json"), "utf8")) as { cost?: { estimated_usd_micros?: unknown } };
        const micros = meta.cost?.estimated_usd_micros;
        if (typeof micros === "number") return micros / 1_000_000;
      } catch {
        /* the session is in another workspace */
      }
    }
  } catch {
    /* no Tirion storage here */
  }
  return undefined;
}

export function isConnectionLost(o: TirionOutcome): boolean {
  return o.exitCode === EXIT_CONNECTION_LOST || /ECONNRESET|ETIMEDOUT|ENOTFOUND|connection (lost|reset|closed)/i.test(o.stderr ?? "");
}

/** Tirion could not run at all. Nothing is saved and no attempt is used up: try the same case later. */
export class TirionUnavailableError extends Error {}

export interface SurgeonRun {
  readonly attempt: number;
  readonly exitCode: number;
  readonly costUsd?: number;
  readonly durationMs: number;
  /** Connection-lost retries that did not count as an attempt. */
  readonly connectionRetries: number;
  readonly promptFile: string;
  readonly resultFile: string;
}

export interface SurgeonOptions {
  readonly store: FixStore;
  readonly log: RunLog;
  readonly slug: string;
  readonly caseDir: string;
  readonly cloneDir: string;
  readonly attempt: number;
  readonly prompt: string;
  readonly runner?: TirionRunner;
  readonly timeoutSec?: number;
  /** Most connection-lost retries per run; the wait doubles each time from baseWaitMs. */
  readonly maxConnectionRetries?: number;
  readonly baseWaitMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

async function runWithRetries(o: SurgeonOptions, req: TirionRequest): Promise<{ outcome: TirionOutcome; retries: number }> {
  const run = o.runner ?? spawnTirion;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const max = o.maxConnectionRetries ?? 6;
  for (let retries = 0; ; retries++) {
    const outcome = await run(req);
    if (!isConnectionLost(outcome) || outcome.exitCode === 0) return { outcome, retries };
    if (retries >= max) return { outcome, retries };
    const wait = Math.min((o.baseWaitMs ?? 30_000) * 2 ** retries, 600_000);
    o.log.append({ event: "tirion.connection_lost", case: o.slug, attempt: o.attempt, exitCode: outcome.exitCode, waitMs: wait, retry: retries + 1 });
    await sleep(wait);
  }
}

/**
 * One Surgeon attempt, as an Omega workflow step. A finished attempt is saved and never run again.
 * Exit 75 or a lost connection: wait, then run the same prompt again without counting an attempt.
 */
export async function runSurgeon(o: SurgeonOptions): Promise<{ run: SurgeonRun; cached: boolean }> {
  const key = `a${o.attempt}.surgeon`;
  if (o.store.has(key)) return { run: o.store.get<SurgeonRun>(key) as SurgeonRun, cached: true };
  mkdirSync(o.caseDir, { recursive: true });
  const promptFile = join(o.caseDir, `a${o.attempt}.prompt.md`);
  const resultFile = join(o.caseDir, `a${o.attempt}.tirion-result.json`);
  writeFileSync(promptFile, o.prompt); // outside the clone
  const req: TirionRequest = { cloneDir: o.cloneDir, promptFile, resultFile, timeoutSec: o.timeoutSec ?? TIRION_TIMEOUT_SEC };
  let produced: SurgeonRun | undefined;
  let unavailable: TirionUnavailableError | undefined;
  const tools = new ToolRegistry().register({
    name: "run_tirion",
    description: "Start Tirion headless on one case in its own clone.",
    inputSchema: { type: "object" },
    annotations: { idempotent: false },
    async execute() {
      logHandoff(o.log, o.slug, "omega", "tirion", { attempt: o.attempt, promptFile, timeoutSec: req.timeoutSec });
      const t0 = performance.now();
      const { outcome, retries } = await runWithRetries(o, req);
      const durationMs = Math.round(performance.now() - t0);
      const neverStarted = outcome.spawnError !== undefined && outcome.spawnError !== "outer timeout";
      if (neverStarted || (outcome.exitCode !== 0 && isConnectionLost(outcome))) {
        unavailable = new TirionUnavailableError(outcome.spawnError ?? `Tirion lost its connection (exit ${outcome.exitCode}) ${retries + 1} times`);
        throw unavailable;
      }
      let cost: number | undefined;
      try {
        const result: unknown = JSON.parse(readFileSync(resultFile, "utf8"));
        cost = findCostUsd(result) ?? sessionCostUsd(result);
      } catch {
        /* no result file: the run died before writing it */
      }
      produced = { attempt: o.attempt, exitCode: outcome.exitCode, ...(cost !== undefined ? { costUsd: cost } : {}), durationMs, connectionRetries: retries, promptFile, resultFile };
      logHandoff(o.log, o.slug, "tirion", "omega", {
        attempt: o.attempt, exitCode: outcome.exitCode, costUsd: cost ?? null, durationMs, connectionRetries: retries,
        ...(outcome.spawnError ? { error: outcome.spawnError } : {})
      });
      return { exitCode: outcome.exitCode };
    }
  });
  const wf: AgentWorkflow = {
    id: `surgeon.${o.slug}.a${o.attempt}`,
    name: `Surgeon attempt ${o.attempt}`,
    entryNodeIds: ["tirion"],
    nodes: [{ id: "tirion", kind: "tool", config: { tool: "run_tirion", arguments: {} } }],
    edges: []
  };
  const out = await new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools }), journal: false }).run(wf, { input: {} });
  if (unavailable) throw unavailable;
  if (out.status !== "succeeded" || !produced) throw new Error(`surgeon workflow ended ${out.status}`);
  o.store.set(key, produced);
  return { run: produced, cached: false };
}
