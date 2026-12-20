import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, fsyncSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";

/** Write JSON atomically: temp file in the same directory, fsync, then rename over the target. */
export function atomicWriteJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeFileSync(fd, JSON.stringify(value, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

/** Read JSON, or undefined if the file is missing or not valid JSON (a torn file is never trusted). */
export function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(sk|pk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*)=\S+/g
];

/** Strip anything that looks like a credential before it reaches disk. */
export function redact(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[REDACTED]");
  return out;
}

export interface LogEvent {
  readonly event: string;
  readonly [key: string]: unknown;
}

/** Append-only JSONL event log. Every entry is stamped with the real time of the append. */
export class RunLog {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
  }

  private lastMs = 0;

  append(event: LogEvent): void {
    // Never stamp an entry earlier than the one before it in this file.
    this.lastMs = Math.max(this.lastMs, Date.now());
    const line = redact(JSON.stringify({ ...event, ts: new Date(this.lastMs).toISOString(), pid: process.pid }));
    appendFileSync(this.path, `${line}\n`);
  }
}

export interface RunPaths {
  readonly dir: string;
  readonly log: string;
  readonly meta: string;
  readonly checkpoint: string;
  batch(batchId: string): string;
}

export function runPaths(runsRoot: string, runId: string): RunPaths {
  const dir = join(runsRoot, runId);
  return {
    dir,
    log: join(dir, "log.jsonl"),
    meta: join(dir, "meta.json"),
    checkpoint: join(dir, "checkpoint.json"),
    batch: (batchId) => join(dir, "batches", `${batchId}.json`)
  };
}

/** Stable batch ID: run, round, test file and batch index. Same inputs always give the same ID. */
export function batchId(runId: string, round: number, file: string, index: number): string {
  const slug = file.replace(/\.test\.ts$/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${runId}.r${String(round).padStart(3, "0")}.${slug}.b${String(index).padStart(2, "0")}`;
}
