import { join } from "node:path";
import { atomicWriteJson, readJson, runPaths, type RunLog } from "./store.ts";
import type { JsonObject } from "@future-agi/omega-core";

export type CaseStatus = "running" | "merged" | "awaiting human merge" | "needs human" | "skipped";

/** Everything the fix loop remembers about one case. Saved atomically after every finished step. */
export interface CaseFix {
  readonly runId: string;
  readonly slug: string;
  readonly testName: string;
  /** The trial verdict this fix started from. */
  readonly verdict: string;
  /** True for a hung jury or a test edit: the merge is left to a person. */
  humanReview: boolean;
  status: CaseStatus;
  statusReason?: string;
  /** Surgeon attempts that count against the limit of 3. */
  attempts: number;
  /** Real AI calls made for this case by the Clerk (counts against the per-case cap). */
  aiCalls: number;
  /** Finished steps by key, e.g. "a1.surgeon", "a1.judge", "pr", "merge". A key present means: never do it again. */
  steps: Record<string, unknown>;
  updatedAt: string;
}

export interface FixPaths {
  readonly dir: string;
  readonly log: string;
  caseDir(slug: string): string;
  state(slug: string): string;
}

/** runs/<run-id>/fix/ holds the fix log and one folder per case. */
export function fixPaths(runsRoot: string, runId: string): FixPaths {
  const dir = join(runPaths(runsRoot, runId).dir, "fix");
  return { dir, log: join(dir, "log.jsonl"), caseDir: (slug) => join(dir, slug), state: (slug) => join(dir, slug, "state.json") };
}

export class FixStore {
  readonly path: string;
  private data: CaseFix;

  constructor(path: string, init: Pick<CaseFix, "runId" | "slug" | "testName" | "verdict" | "humanReview">) {
    this.path = path;
    const saved = readJson<CaseFix>(path);
    // A saved file for this case wins; it holds the finished steps.
    this.data = saved && saved.slug === init.slug ? saved : { ...init, status: "running", attempts: 0, aiCalls: 0, steps: {}, updatedAt: new Date().toISOString() };
    if (saved && saved.slug === init.slug && init.humanReview) this.data.humanReview = true;
  }

  get state(): CaseFix {
    return this.data;
  }

  save(): void {
    this.data.updatedAt = new Date().toISOString();
    atomicWriteJson(this.path, this.data);
  }

  has(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data.steps, key);
  }

  get<T>(key: string): T | undefined {
    return this.has(key) ? (this.data.steps[key] as T) : undefined;
  }

  /** Save a finished step. */
  set(key: string, value: unknown): void {
    this.data.steps[key] = value;
    this.save();
  }

  /** Run `fn` only if the step is not already finished; its result is saved before it is returned. */
  async once<T>(key: string, fn: () => Promise<T>): Promise<{ value: T; cached: boolean }> {
    if (this.has(key)) return { value: this.data.steps[key] as T, cached: true };
    const value = await fn();
    this.set(key, value);
    return { value, cached: false };
  }

  setStatus(status: CaseStatus, reason?: string): void {
    this.data.status = status;
    if (reason !== undefined) this.data.statusReason = reason;
    this.save();
  }
}

/** One handoff between two parties, with a real timestamp (added by the log). */
export function logHandoff(log: RunLog, slug: string, from: string, to: string, detail: JsonObject = {}): void {
  log.append({ event: "handoff", case: slug, from, to, ...detail });
}
