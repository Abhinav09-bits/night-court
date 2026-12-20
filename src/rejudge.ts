import { join } from "node:path";
import { AGENT_IDS, parseArgument, parseRebuttal, type Parsed } from "./agents.ts";
import { buildCases, slugOf } from "./case.ts";
import { atomicWriteJson, readJson, RunLog, runPaths } from "./store.ts";
import { detectiveRerun, type TrialResult } from "./trial.ts";
import { decide } from "./verdict.ts";

function parseTurn<T>(turns: Record<string, string>, id: string, parse: (t: string) => Parsed<T>): T | undefined {
  for (const key of [id, `${id}-repair`]) {
    const raw = turns[key];
    if (raw === undefined) continue;
    const p = parse(raw);
    if (p.ok) return p.value;
  }
  return undefined;
}

/**
 * Judge a saved trial again from its saved turns and cached reruns. Makes no AI call.
 * The original result.json is left as it was; the new verdict goes to rejudge.json.
 */
export async function rejudgeTrial(o: { cwd: string; runsRoot: string; runId: string; test?: string }): Promise<TrialResult[]> {
  const trialDir = join(runPaths(o.runsRoot, o.runId).dir, "trial");
  const log = new RunLog(join(trialDir, "log.jsonl"));
  const wanted = (o.test ?? "invoice date").toLowerCase();
  const out: TrialResult[] = [];
  for (const c of buildCases(o.runsRoot, o.runId, o.cwd).filter((x) => x.testName.toLowerCase().includes(wanted))) {
    const dir = join(trialDir, slugOf(c.testName));
    const saved = readJson<TrialResult>(join(dir, "result.json"));
    if (!saved) continue;
    const t = saved.turns;
    const po = parseTurn(t, AGENT_IDS.prosecutorOpening, parseArgument);
    const dop = parseTurn(t, AGENT_IDS.defenderOpening, parseArgument);
    const pr = parseTurn(t, AGENT_IDS.prosecutorRebuttal, parseRebuttal);
    const dr = parseTurn(t, AGENT_IDS.defenderRebuttal, parseRebuttal);
    log.append({ event: "rejudge.started", test: c.testName, aiCalls: 0 });
    const verdict = await decide(
      o.cwd, c,
      { side: "prosecutor", argument: pr?.revised ?? po, concede: pr?.concede ?? false },
      { side: "defender", argument: dr?.revised ?? dop, concede: dr?.concede ?? false },
      detectiveRerun(o.cwd, dir, log, c)
    );
    const result: TrialResult = { ...saved, verdict };
    atomicWriteJson(join(dir, "rejudge.json"), { ...result, rejudgedAt: new Date().toISOString() });
    log.append({ event: "rejudge.verdict", test: c.testName, verdict: verdict.verdict, reason: verdict.reason, humanReview: verdict.humanReview });
    out.push(result);
  }
  return out;
}
