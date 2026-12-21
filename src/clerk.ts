import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, type AgentSpec, type AgentWorkflow, type ModelProvider } from "@future-agi/omega-core";
import { logHandoff, type FixStore } from "./fix-state.ts";
import type { SonarIssue } from "./fix-types.ts";
import { redact, type RunLog } from "./store.ts";
import { DEFAULT_MAX_AI_CALLS, persistentProvider } from "./trial.ts";

export const CLERK_ID = "clerk";
const MAX_ISSUES = 25;
const MAX_INSTRUCTIONS_CHARS = 1500;

const INSTRUCTIONS = `You are the Clerk of Night Court. A coding agent (the Surgeon) tried to fix a flaky test and a plain-code Judge or SonarQube rejected the attempt. Your input is JSON: "judgeReason" (why the Judge failed it), "sonarIssues" (new SonarQube issues) and "attempt". Write SHORT instructions for the Surgeon's next attempt: at most 8 lines, plain text, no JSON. Say what to change and what to leave alone. Never suggest deleting, skipping or loosening a test or assertion, adding retries or sleeps, or touching files unrelated to the case. Use only facts in the input.`;

/** How many AI calls the trial already made for this case: they share the per-case cap with the Clerk. */
export function trialCallsMade(trialCaseDir: string): number {
  const dir = join(trialCaseDir, "calls");
  return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")).length : 0;
}

export interface ClerkOptions {
  readonly provider: ModelProvider;
  readonly store: FixStore;
  readonly log: RunLog;
  readonly slug: string;
  readonly caseDir: string;
  /** runs/<id>/trial/<slug>: its saved calls count toward the cap. */
  readonly trialCaseDir: string;
  readonly attempt: number;
  readonly judgeReason: string;
  readonly sonarIssues: readonly SonarIssue[];
  readonly maxCalls?: number;
  /** Test seam for the wait between retries. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Short instructions for the Surgeon's next attempt. A finished Clerk turn is saved and never asked again. */
export async function runClerk(o: ClerkOptions): Promise<{ instructions: string; cached: boolean }> {
  const key = `a${o.attempt}.clerk`;
  if (o.store.has(key)) return { instructions: o.store.get<string>(key) as string, cached: true };
  logHandoff(o.log, o.slug, "judge", "clerk", { attempt: o.attempt, issues: o.sonarIssues.length });
  const cap = o.maxCalls ?? DEFAULT_MAX_AI_CALLS;
  // The cap is per case: calls the trial made are spent already. persistentProvider counts the Clerk's own saved calls.
  const left = Math.max(0, cap - trialCallsMade(o.trialCaseDir));
  const provider = persistentProvider(o.provider, { dir: join(o.caseDir, "clerk"), log: o.log, maxCalls: left });
  const input = JSON.stringify({
    attempt: o.attempt,
    judgeReason: redact(o.judgeReason).slice(0, 2000),
    sonarIssues: o.sonarIssues.slice(0, MAX_ISSUES).map((i) => ({ rule: i.rule, severity: i.severity, file: i.file, line: i.line, message: i.message.slice(0, 300) }))
  });
  const spec = { id: CLERK_ID, name: "Clerk", instructions: INSTRUCTIONS, model: provider.id, temperature: 0.2 } as AgentSpec;
  const wf: AgentWorkflow = {
    id: `clerk.${o.slug}.a${o.attempt}`,
    name: `Clerk for attempt ${o.attempt}`,
    entryNodeIds: [CLERK_ID],
    outputNodeId: CLERK_ID,
    nodes: [{ id: CLERK_ID, kind: "agent", config: { agentId: CLERK_ID, input } }],
    edges: []
  };
  const ask = async (): Promise<string | undefined> => {
    let text: string | undefined;
    const out = await new AgentWorkflowRunner({
      runtime: new OmegaRuntime({ providers: new ProviderRegistry().register(provider) }),
      agents: [spec],
      journal: false,
      onEvent: (e) => {
        if (e.kind === "workflow.step.finished" && e.output !== undefined) {
          const c = typeof e.output === "string" ? e.output : (e.output as { content?: unknown }).content;
          text = typeof c === "string" ? c : JSON.stringify(e.output);
        }
      }
    }).run(wf, { input: {} });
    return out.status === "succeeded" && text?.trim() ? text : undefined;
  };
  // A stalled or lost model stream is retried with growing waits. A failed call is not saved, so it does not use up the cap.
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // a spent quota will not come back in a minute: do not wait for it here
  const blocked = (): boolean => (o.provider as { quotaBlockedUntil?: () => number | undefined }).quotaBlockedUntil?.() !== undefined;
  let text = left > 0 ? await ask() : undefined;
  for (let retry = 1; !text && left > 0 && !blocked() && retry <= 3; retry++) {
    o.log.append({ event: "clerk.retry", case: o.slug, attempt: o.attempt, retry, waitMs: retry * 30_000 });
    await sleep(retry * 30_000);
    text = await ask();
  }
  if (!text && blocked()) throw new Error("clerk: the model's quota is spent");
  if (!text) throw new Error(left > 0 ? "clerk got no reply from the model after 4 tries; run npm run fix again" : "clerk: AI call cap reached for this case");
  const instructions = redact(text.trim()).slice(0, MAX_INSTRUCTIONS_CHARS);
  o.store.state.aiCalls = trialCallsMade(o.trialCaseDir) + trialCallsMade(join(o.caseDir, "clerk"));
  o.store.set(key, instructions);
  logHandoff(o.log, o.slug, "clerk", "surgeon", { attempt: o.attempt, chars: instructions.length });
  return { instructions, cached: false };
}
