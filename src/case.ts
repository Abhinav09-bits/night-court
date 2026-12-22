import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve, sep } from "node:path";
import type { BatchResult } from "./detective.ts";
import { atomicWriteJson, readJson, redact, runPaths } from "./store.ts";

/** True when `word` occurs in `text` as a whole identifier (not inside a longer one). No regex built from input. */
function hasWord(text: string, word: string): boolean {
  const isId = (ch: string | undefined): boolean => ch !== undefined && /\w/.test(ch);
  for (let i = text.indexOf(word); i >= 0 && word !== ""; i = text.indexOf(word, i + 1)) {
    if (!isId(text[i - 1]) && !isId(text[i + word.length])) return true;
  }
  return false;
}

export interface Tally {
  runs: number;
  failures: number;
}

export interface SourceFile {
  readonly path: string;
  readonly startLine: number;
  /** Lines prefixed with their real line number, "  12: code". */
  readonly text: string;
}

export interface FlakyCase {
  readonly runId: string;
  readonly testName: string;
  readonly slug: string;
  readonly file: string;
  readonly totals: Tally & { readonly rate: number };
  readonly byTz: Record<string, Tally>;
  readonly byDelayMs: Record<string, Tally>;
  readonly byTzDelay: Record<string, Tally>;
  readonly errors: readonly { readonly message: string; readonly count: number }[];
  /** Every batch that ran this test, with its run and failure counts. The verdict checks evidence IDs against this. */
  readonly batchIndex: Record<string, Tally>;
  readonly testSource: SourceFile;
  readonly relatedSource: readonly SourceFile[];
}

/** The only way source is read: it refuses ANSWERS.md and anything outside the project. */
export function safeReadText(cwd: string, rel: string): string {
  const abs = resolve(cwd, rel);
  if (!abs.startsWith(resolve(cwd) + sep)) throw new Error(`refusing to read outside the project: ${rel}`);
  if (/answers/i.test(abs.split(sep).pop() ?? "")) throw new Error("refusing to read ANSWERS.md");
  return readFileSync(abs, "utf8");
}

export function slugOf(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

function bump(map: Record<string, Tally>, key: string, failed: boolean): void {
  const t = (map[key] ??= { runs: 0, failures: 0 });
  t.runs += 1;
  if (failed) t.failures += 1;
}

function numbered(lines: string[], from: number): string {
  return lines.map((l, i) => `${String(from + i).padStart(4)}: ${l}`).join("\n");
}

function extractTest(cwd: string, file: string, fullName: string): SourceFile {
  const lines = safeReadText(cwd, file).split("\n");
  const start = lines.findIndex((l) => {
    const m = l.match(/\bit\(\s*"([^"]+)"/);
    return m?.[1] !== undefined && fullName.endsWith(m[1]);
  });
  if (start < 0) return { path: file, startLine: 1, text: numbered(lines.slice(0, 80), 1) };
  let end = start;
  while (end < lines.length && !/^ {2}\}\);/.test(lines[end] ?? "")) end++;
  return { path: file, startLine: start + 1, text: numbered(lines.slice(start, end + 1), start + 1) };
}

function relatedFiles(cwd: string, file: string, testText: string): SourceFile[] {
  const out: SourceFile[] = [];
  const src = safeReadText(cwd, file);
  for (const m of src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"(\.[^"]+)"/g)) {
    const names = (m[1] ?? "").split(",").map((s) => s.trim().replace(/^type\s{1,20}/, "").split(/\s{1,20}as\s{1,20}/)[0] ?? "").filter(Boolean);
    if (!names.some((n) => hasWord(testText, n))) continue;
    const rel = posix.join(dirname(file), m[2] as string);
    if (out.some((o) => o.path === rel)) continue;
    const lines = safeReadText(cwd, rel).split("\n").slice(0, 150);
    out.push({ path: rel, startLine: 1, text: numbered(lines, 1) });
  }
  return out;
}

interface Acc extends Tally {
  file: string;
  byTz: Record<string, Tally>;
  byDelayMs: Record<string, Tally>;
  byTzDelay: Record<string, Tally>;
  errors: Map<string, number>;
  batchIndex: Record<string, Tally>;
}

/** Build one case per flaky test (failed in some runs, passed in others). Batch files are read one at a time. */
export function buildCases(runsRoot: string, runId: string, cwd: string): FlakyCase[] {
  const paths = runPaths(runsRoot, runId);
  const dir = join(paths.dir, "batches");
  if (!existsSync(dir)) throw new Error(`no batches directory for ${runId}`);
  const accs = new Map<string, Acc>();
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    const b = readJson<BatchResult>(join(dir, name));
    if (!b || !Array.isArray(b.runs)) continue;
    for (const r of b.runs) {
      for (const t of r.tests) {
        let a = accs.get(t.name);
        if (!a) {
          a = { runs: 0, failures: 0, file: r.file, byTz: {}, byDelayMs: {}, byTzDelay: {}, errors: new Map(), batchIndex: {} };
          accs.set(t.name, a);
        }
        const failed = t.status === "failed";
        a.runs += 1;
        if (failed) a.failures += 1;
        bump(a.byTz, r.conditions.tz, failed);
        bump(a.byDelayMs, String(r.conditions.delayMs), failed);
        bump(a.byTzDelay, `${r.conditions.tz}|${r.conditions.delayMs}`, failed);
        bump(a.batchIndex, b.batchId, failed);
        if (failed && t.message) {
          const msg = redact(t.message).slice(0, 200);
          a.errors.set(msg, (a.errors.get(msg) ?? 0) + 1);
        }
      }
    }
  }
  const cases: FlakyCase[] = [];
  for (const [testName, a] of [...accs].sort((x, y) => x[0].localeCompare(y[0]))) {
    if (a.failures === 0 || a.failures === a.runs) continue;
    const testSource = extractTest(cwd, a.file, testName);
    cases.push({
      runId,
      testName,
      slug: slugOf(testName),
      file: a.file,
      totals: { runs: a.runs, failures: a.failures, rate: Number((a.failures / a.runs).toFixed(4)) },
      byTz: a.byTz,
      byDelayMs: a.byDelayMs,
      byTzDelay: a.byTzDelay,
      errors: [...a.errors].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([message, count]) => ({ message, count })),
      batchIndex: a.batchIndex,
      testSource,
      relatedSource: relatedFiles(cwd, a.file, testSource.text)
    });
  }
  return cases;
}

export function writeCase(runsRoot: string, c: FlakyCase): string {
  const path = join(runPaths(runsRoot, c.runId).dir, "trial", "cases", `${c.slug}.json`);
  atomicWriteJson(path, c);
  return path;
}

/** The short summary the AI sees: rates, top errors and capped batch samples. Never raw batch files. */
export function summaryForAI(c: FlakyCase, sampleSize = 8): Record<string, unknown> {
  const rated = (m: Record<string, Tally>, top = 20) =>
    Object.entries(m)
      .map(([k, t]) => ({ condition: k, runs: t.runs, failures: t.failures, rate: Number((t.failures / t.runs).toFixed(3)) }))
      .sort((a, b) => b.rate - a.rate)
      .slice(0, top);
  const batches = Object.entries(c.batchIndex);
  const failing = batches.filter(([, t]) => t.failures > 0).sort((a, b) => b[1].failures - a[1].failures).slice(0, sampleSize);
  const passing = batches.filter(([, t]) => t.failures === 0).slice(0, sampleSize);
  return {
    test: c.testName,
    testFile: c.file,
    totals: c.totals,
    batchesWithThisTest: batches.length,
    batchesWithAnyFailure: batches.filter(([, t]) => t.failures > 0).length,
    failureRateByTimezone: rated(c.byTz),
    failureRateByDelayMs: rated(c.byDelayMs),
    failureRateByTimezoneAndDelay: rated(c.byTzDelay),
    topErrors: c.errors.slice(0, 5),
    sampleFailingBatches: failing.map(([id, t]) => ({ batchId: id, runs: t.runs, failures: t.failures })),
    samplePassingBatches: passing.map(([id, t]) => ({ batchId: id, runs: t.runs, failures: t.failures })),
    testSource: c.testSource,
    relatedSource: c.relatedSource
  };
}
