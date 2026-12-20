import { safeReadText, type FlakyCase } from "./case.ts";
import type { Argument, Condition, Side } from "./agents.ts";

/** Reruns the case's test once under a condition. Resolves true when the test FAILED. */
export type Rerun = (cond: Condition, index: number) => Promise<boolean>;

export const RERUNS_PER_CONDITION = 4;
/** A FAIL prediction holds when at least this share of reruns failed. */
export const FAIL_THRESHOLD = 0.5;
/** A PASS prediction holds when at most this share of reruns failed. */
export const PASS_THRESHOLD = 0.25;

export interface ConditionCheck {
  readonly condition: Condition;
  readonly predicted: "fail" | "pass";
  readonly runs: number;
  readonly failures: number;
  readonly held: boolean;
}

export interface SideReport {
  readonly side: Side;
  readonly argumentValid: boolean;
  readonly conceded: boolean;
  readonly fabricatedBatchIds: readonly string[];
  readonly evidenceOk: boolean;
  readonly fault: { readonly ok: boolean; readonly reason: string };
  readonly cause: { readonly confirmed: boolean; readonly checks: readonly ConditionCheck[] };
}

export interface Verdict {
  /** "test": the test is at fault (prosecutor wins). "app": the app code is at fault (defender wins). */
  readonly verdict: "test" | "app" | "needs human" | "hung jury";
  readonly reason: string;
  /** Always true for "hung jury" and "needs human": a person must look at it, and a merge is never automatic. */
  readonly humanReview: boolean;
  readonly prosecutor: SideReport;
  readonly defender: SideReport;
}

export interface SideInput {
  readonly side: Side;
  /** Final argument after the rebuttal; undefined when the side never produced a valid one. */
  readonly argument: Argument | undefined;
  readonly concede: boolean;
}

const norm = (s: string): string => s.replace(/^\s*\d+:\s?/, "").replace(/\s+/g, " ").trim();

/** Is the quoted line really at that file and line, in a file this side is allowed to blame? */
export function checkFault(cwd: string, c: FlakyCase, side: Side, fault: Argument["fault"]): { ok: boolean; reason: string } {
  const allowed = side === "prosecutor" ? [c.testSource.path] : c.relatedSource.map((s) => s.path);
  if (!allowed.includes(fault.file)) return { ok: false, reason: `${fault.file} is not ${side === "prosecutor" ? "the test file" : "an app source file in the case"}` };
  let lines: string[];
  try {
    lines = safeReadText(cwd, fault.file).split("\n");
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  const real = lines[fault.line - 1];
  if (real === undefined) return { ok: false, reason: `${fault.file} has no line ${fault.line}` };
  const a = norm(real);
  const q = norm(fault.quote);
  if (a === q || (q.length >= 8 && a.includes(q))) return { ok: true, reason: "quote matches the real line" };
  return { ok: false, reason: `quote does not match ${fault.file}:${fault.line}` };
}

async function checkCause(arg: Argument, rerun: Rerun): Promise<ConditionCheck[]> {
  const checks: ConditionCheck[] = [];
  const groups: [readonly Condition[], "fail" | "pass"][] = [[arg.cause.failConditions, "fail"], [arg.cause.passConditions, "pass"]];
  for (const [conds, predicted] of groups) {
    for (const condition of conds) {
      let failures = 0;
      for (let i = 0; i < RERUNS_PER_CONDITION; i++) if (await rerun(condition, i)) failures += 1;
      const rate = failures / RERUNS_PER_CONDITION;
      checks.push({ condition, predicted, runs: RERUNS_PER_CONDITION, failures, held: predicted === "fail" ? rate >= FAIL_THRESHOLD : rate <= PASS_THRESHOLD });
    }
  }
  return checks;
}

async function reportSide(cwd: string, c: FlakyCase, s: SideInput, rerun: Rerun): Promise<SideReport> {
  const a = s.argument;
  if (!a) {
    return { side: s.side, argumentValid: false, conceded: s.concede, fabricatedBatchIds: [], evidenceOk: false, fault: { ok: false, reason: "no valid argument" }, cause: { confirmed: false, checks: [] } };
  }
  const fabricated = a.cause.evidenceBatchIds.filter((id) => !Object.prototype.hasOwnProperty.call(c.batchIndex, id));
  const evidenceOk = fabricated.length === 0 && a.cause.evidenceBatchIds.length > 0;
  // A side that cites made-up batches is not rerun: its evidence is already rejected.
  const checks = evidenceOk ? await checkCause(a, rerun) : [];
  return {
    side: s.side,
    argumentValid: true,
    conceded: s.concede,
    fabricatedBatchIds: fabricated,
    evidenceOk,
    fault: checkFault(cwd, c, s.side, a.fault),
    cause: { confirmed: checks.length > 0 && checks.every((k) => k.held), checks }
  };
}

/** The verdict, in plain code. If one side concedes and the other's cause is confirmed, the other side wins; else a human decides. */
export async function decide(cwd: string, c: FlakyCase, prosecutor: SideInput, defender: SideInput, rerun: Rerun): Promise<Verdict> {
  const p = await reportSide(cwd, c, prosecutor, rerun);
  const d = await reportSide(cwd, c, defender, rerun);
  const base = { prosecutor: p, defender: d };
  const needs = (reason: string): Verdict => ({ verdict: "needs human", reason, humanReview: true, ...base });
  if (p.conceded === d.conceded) {
    if (p.conceded) return needs("both sides conceded");
    const solid = (s: SideReport): boolean => s.argumentValid && s.evidenceOk && s.cause.confirmed && s.fault.ok;
    if (solid(p) && solid(d)) {
      return { verdict: "hung jury", reason: "no side conceded; both causes were confirmed by reruns and both quoted lines are real", humanReview: true, ...base };
    }
    return needs("no side conceded");
  }
  const winner = p.conceded ? d : p;
  const loser = p.conceded ? p : d;
  if (!winner.argumentValid) return needs(`${loser.side} conceded but ${winner.side} has no valid argument`);
  if (!winner.evidenceOk) return needs(`${loser.side} conceded but ${winner.side}'s evidence is rejected (fabricated or missing batch IDs: ${winner.fabricatedBatchIds.join(", ") || "none cited"})`);
  if (!winner.cause.confirmed) return needs(`${loser.side} conceded but ${winner.side}'s cause was not confirmed by the reruns`);
  if (!winner.fault.ok) return needs(`${loser.side} conceded and ${winner.side}'s cause is confirmed, but its fault quote failed: ${winner.fault.reason}`);
  return {
    verdict: winner.side === "prosecutor" ? "test" : "app",
    reason: `${loser.side} conceded and ${winner.side}'s cause was confirmed by reruns; its quoted line is real`,
    humanReview: false,
    ...base
  };
}
