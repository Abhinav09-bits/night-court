import type { AgentSpec, AgentWorkflow, JsonObject } from "@future-agi/omega-core";
import { DELAYS_MS, TIMEZONES } from "./detective.ts";

export type Side = "prosecutor" | "defender";

export interface Condition {
  readonly tz: string;
  readonly delayMs: number;
  readonly shuffleSeed?: number;
}

export interface Argument {
  readonly cause: {
    readonly failConditions: readonly Condition[];
    readonly passConditions: readonly Condition[];
    readonly explanation: string;
    readonly evidenceBatchIds: readonly string[];
  };
  readonly fault: {
    readonly file: string;
    readonly line: number;
    readonly quote: string;
    readonly explanation: string;
  };
}

export interface Rebuttal {
  readonly concede: boolean;
  readonly reason: string;
  /** A side may sharpen its argument in the rebuttal; absent means the opening stands. */
  readonly revised?: Argument;
}

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export const AGENT_IDS = {
  prosecutorOpening: "prosecutor-opening",
  defenderOpening: "defender-opening",
  prosecutorRebuttal: "prosecutor-rebuttal",
  defenderRebuttal: "defender-rebuttal"
} as const;

/** The JSON object in a model reply, tolerating a code fence or chatter around it. */
export function extractJson(text: string): unknown {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("no JSON object in reply");
  return JSON.parse(text.slice(a, b + 1));
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseConditions(v: unknown, what: string): Condition[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > 3) throw new Error(`${what} must be a list of 1 to 3 conditions`);
  return v.map((c) => {
    if (!isObj(c)) throw new Error(`${what}: condition must be an object`);
    const tz = c["tz"];
    const delayMs = c["delayMs"];
    if (typeof tz !== "string" || !(TIMEZONES as readonly string[]).includes(tz)) throw new Error(`${what}: tz must be one of ${TIMEZONES.join(", ")}`);
    if (typeof delayMs !== "number" || !(DELAYS_MS as readonly number[]).includes(delayMs)) throw new Error(`${what}: delayMs must be one of ${DELAYS_MS.join(", ")}`);
    const seed = c["shuffleSeed"];
    if (seed !== undefined && (!Number.isInteger(seed) || (seed as number) < 0)) throw new Error(`${what}: shuffleSeed must be a non-negative integer`);
    return { tz, delayMs, ...(seed !== undefined ? { shuffleSeed: seed as number } : {}) };
  });
}

function parseArgumentObject(o: Record<string, unknown>): Argument {
  const cause = o["cause"];
  const fault = o["fault"];
  if (!isObj(cause)) throw new Error("missing cause object");
  if (!isObj(fault)) throw new Error("missing fault object");
  const ids = cause["evidenceBatchIds"];
  if (!Array.isArray(ids) || ids.length > 20 || ids.some((i) => typeof i !== "string")) throw new Error("evidenceBatchIds must be a list of at most 20 strings");
  if (typeof cause["explanation"] !== "string" || !cause["explanation"].trim()) throw new Error("cause.explanation must be text");
  const { file, line, quote, explanation } = fault;
  if (typeof file !== "string" || !file) throw new Error("fault.file must be a path");
  if (!Number.isInteger(line) || (line as number) < 1) throw new Error("fault.line must be a positive integer");
  if (typeof quote !== "string" || !quote.trim()) throw new Error("fault.quote must be the quoted line");
  if (typeof explanation !== "string" || !explanation.trim()) throw new Error("fault.explanation must be text");
  return {
    cause: {
      failConditions: parseConditions(cause["failConditions"], "cause.failConditions"),
      passConditions: parseConditions(cause["passConditions"], "cause.passConditions"),
      explanation: cause["explanation"],
      evidenceBatchIds: ids as string[]
    },
    fault: { file, line: line as number, quote, explanation }
  };
}

export function parseArgument(text: string): Parsed<Argument> {
  try {
    const o = extractJson(text);
    if (!isObj(o)) throw new Error("reply is not a JSON object");
    return { ok: true, value: parseArgumentObject(o) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function parseRebuttal(text: string): Parsed<Rebuttal> {
  try {
    const o = extractJson(text);
    if (!isObj(o)) throw new Error("reply is not a JSON object");
    if (typeof o["concede"] !== "boolean") throw new Error("concede must be true or false");
    if (typeof o["reason"] !== "string" || !o["reason"].trim()) throw new Error("reason must be text");
    const revised = o["revised"];
    return { ok: true, value: { concede: o["concede"], reason: o["reason"], ...(isObj(revised) ? { revised: parseArgumentObject(revised) } : {}) } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const ARGUMENT_SHAPE = `{
  "cause": {
    "failConditions": [ { "tz": "<one of ${TIMEZONES.join(" | ")}>", "delayMs": <one of ${DELAYS_MS.join(" | ")}> } ],
    "passConditions": [ { "tz": "...", "delayMs": 0 } ],
    "explanation": "<why the test fails under failConditions and passes under passConditions>",
    "evidenceBatchIds": [ "<batchId copied from the case summary>" ]
  },
  "fault": {
    "file": "<path exactly as shown in the case>",
    "line": <line number shown in the numbered source>,
    "quote": "<that line, copied exactly>",
    "explanation": "<why this line is to blame>"
  }
}`;

const COMMON = `You are one side in a trial about a flaky test. Your input is JSON state: "case" (a summary of a flaky test: failure rates by condition, top errors, sample batch IDs, numbered source) and "transcript" (earlier turns of the trial). Use only facts in the case. Cite only batch IDs that appear in the case. Give 1 to 3 conditions for each list. Reply with ONE JSON object and nothing else.`;

function opening(side: Side): string {
  const target =
    side === "prosecutor"
      ? "You are the PROSECUTOR. Argue that the TEST is at fault (wrong assumptions, timing, ordering or shared state in the test itself). Your fault must point at a line of the test file."
      : "You are the DEFENDER. Argue that the APP code is at fault (a bug in the code under test). Your fault must point at a line of an app source file shown in the case.";
  return `${COMMON}\n${target}\nReply with exactly this shape:\n${ARGUMENT_SHAPE}`;
}

function rebuttal(side: Side): string {
  const who = side === "prosecutor" ? "PROSECUTOR (the test is at fault)" : "DEFENDER (the app code is at fault)";
  return `${COMMON}\nYou are the ${who}. Read the transcript, which holds both openings. This is your one rebuttal. Concede only if the other side's case explains the evidence better than yours; otherwise rebut it. Reply with exactly this shape, where "revised" is optional and, when given, replaces your opening and has the same shape as an opening:\n{ "concede": true | false, "reason": "<short>", "revised": <optional> }\nOpening shape:\n${ARGUMENT_SHAPE}`;
}

export function agentSpecs(model: string): AgentSpec[] {
  const mk = (id: string, name: string, instructions: string): AgentSpec => ({ id, name, instructions, model, temperature: 0.2 }) as AgentSpec;
  return [
    mk(AGENT_IDS.prosecutorOpening, "Prosecutor (opening)", opening("prosecutor")),
    mk(AGENT_IDS.defenderOpening, "Defender (opening)", opening("defender")),
    mk(AGENT_IDS.prosecutorRebuttal, "Prosecutor (rebuttal)", rebuttal("prosecutor")),
    mk(AGENT_IDS.defenderRebuttal, "Defender (rebuttal)", rebuttal("defender"))
  ];
}

/**
 * The trial as an omega workflow. Each handoff is an edge: prosecutor opens, defender answers, then each side
 * gets one rebuttal. Every turn reads the shared "case" and "transcript" channels and appends its reply.
 */
export function trialWorkflow(slug: string, caseSummary: JsonObject): AgentWorkflow {
  const order = [AGENT_IDS.prosecutorOpening, AGENT_IDS.defenderOpening, AGENT_IDS.prosecutorRebuttal, AGENT_IDS.defenderRebuttal];
  const nodes = order.map((id) => ({
    id,
    kind: "agent" as const,
    label: id,
    outputKey: "transcript",
    config: { agentId: id, inputFrom: "state" }
  }));
  return {
    id: `trial.${slug}`,
    name: `Night Court trial: ${slug}`,
    entryNodeIds: [order[0] as string],
    outputNodeId: order[3] as string,
    nodes,
    edges: order.slice(1).map((id, i) => ({ id: `handoff-${i}`, source: order[i] as string, target: id, kind: "next" as const })),
    state: {
      channels: {
        case: { reducer: "last", default: caseSummary },
        transcript: { reducer: "append", default: [] }
      }
    }
  };
}
