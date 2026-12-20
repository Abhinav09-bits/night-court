import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "./store.ts";

export const TIMEZONES = ["UTC", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland", "Europe/London"] as const;
export const DELAYS_MS = [0, 5, 20, 60] as const;
export const RUNS_PER_BATCH = 10;

export interface Conditions {
  readonly tz: string;
  readonly seed: number;
  readonly delayMs: number;
  readonly shuffleSeed: number;
}

export interface TestResult {
  readonly name: string;
  readonly status: "passed" | "failed" | "skipped";
  readonly durationMs: number;
  readonly message?: string;
}

export interface RunRecord {
  readonly index: number;
  readonly file: string;
  readonly conditions: Conditions;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly failureMessage?: string;
  readonly tests: readonly TestResult[];
}

export interface BatchResult {
  readonly batchId: string;
  readonly round: number;
  readonly file: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly runs: readonly RunRecord[];
}

/** Deterministic conditions: the same (round, batch index, run index) always varies the same way. */
export function conditionsFor(round: number, batchIndex: number, runIndex: number): Conditions {
  const n = round * 1000 + batchIndex * RUNS_PER_BATCH + runIndex;
  return {
    tz: TIMEZONES[n % TIMEZONES.length] ?? "UTC",
    seed: (n * 2654435761) >>> 0,
    delayMs: DELAYS_MS[Math.floor(n / 2) % DELAYS_MS.length] ?? 0,
    shuffleSeed: (n * 40503 + 7) % 1_000_000
  };
}

interface VitestJson {
  testResults?: {
    assertionResults?: { fullName: string; status: string; duration?: number | null; failureMessages?: string[] }[];
    message?: string;
  }[];
}

/** The environment test processes get: the parent's, minus anything that looks like a credential. */
export function scrubbedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|GEMINI|GOOGLE_|AUTH/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

/** Run one whole test file once, shuffled, under the given conditions; record every test. */
export function runFileOnce(cwd: string, file: string, index: number, c: Conditions): Promise<RunRecord> {
  const tmp = mkdtempSync(join(tmpdir(), "nc-run-"));
  const out = join(tmp, "result.json");
  const vitestBin = join(cwd, "node_modules", "vitest", "vitest.mjs");
  const args = [
    vitestBin, "run", "--config", "demo-app/vitest.detective.config.ts", file,
    "--reporter=json", `--outputFile=${out}`,
    "--sequence.shuffle", `--sequence.seed=${c.shuffleSeed}`
  ];
  const env = { ...scrubbedEnv(process.env), TZ: c.tz, NC_SEED: String(c.seed), NC_DELAY_MS: String(c.delayMs) };
  const t0 = performance.now(); // monotonic: wall clock can step backwards (WSL), durations must not
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd, env, timeout: 60_000 }, (err, _stdout, stderr) => {
      const durationMs = Math.max(1, Math.round(performance.now() - t0));
      const exitCode = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      let tests: TestResult[] = [];
      let failureMessage: string | undefined;
      try {
        const json = JSON.parse(readFileSync(out, "utf8")) as VitestJson;
        for (const f of json.testResults ?? []) {
          if (f.message) failureMessage = redact(f.message).slice(0, 2000);
          for (const a of f.assertionResults ?? []) {
            const status = a.status === "passed" ? "passed" : a.status === "failed" ? "failed" : "skipped";
            const msg = a.failureMessages?.[0];
            tests.push({
              name: a.fullName,
              status,
              durationMs: Math.round(a.duration ?? 0),
              ...(msg ? { message: redact(msg).split("\n")[0]?.slice(0, 500) ?? "" } : {})
            });
          }
        }
      } catch {
        failureMessage = redact(stderr || String(err ?? "no result file")).slice(0, 2000);
      }
      rmSync(tmp, { recursive: true, force: true });
      resolve({ index, file, conditions: c, exitCode, durationMs, ...(failureMessage ? { failureMessage } : {}), tests });
    });
  });
}

/** One batch: RUNS_PER_BATCH sequential runs of one file. */
export async function runBatch(cwd: string, id: string, round: number, batchIndex: number, file: string): Promise<BatchResult> {
  const startedAt = new Date().toISOString();
  const runs: RunRecord[] = [];
  for (let i = 0; i < RUNS_PER_BATCH; i++) {
    runs.push(await runFileOnce(cwd, file, i, conditionsFor(round, batchIndex, i)));
  }
  return { batchId: id, round, file, startedAt, endedAt: new Date().toISOString(), runs };
}
