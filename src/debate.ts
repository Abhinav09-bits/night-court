import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  type AgentWorkflowStreamEvent,
  type JsonObject,
  type ModelProvider
} from "@future-agi/omega-core";
import { AGENT_IDS, agentSpecs, trialWorkflow } from "./agents.ts";

export interface DebateHooks {
  onEvent?(e: AgentWorkflowStreamEvent): void;
}

/** A finished agent step's output is the run record; the model's reply is its `content`. */
const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  const c = (v as { content?: unknown } | null)?.content;
  return typeof c === "string" ? c : JSON.stringify(v);
};

/** Run the four-turn trial through omega-core's workflow runner. Returns each turn's raw text, keyed by node id. */
export async function runDebate(provider: ModelProvider, slug: string, caseSummary: JsonObject, hooks: DebateHooks = {}): Promise<Record<string, string>> {
  const providers = new ProviderRegistry().register(provider);
  const finished: Record<string, string> = {};
  const wf = trialWorkflow(slug, caseSummary);
  const out = await new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ providers }),
    agents: agentSpecs(provider.id),
    journal: false,
    onEvent: (e) => {
      if (e.kind === "workflow.step.finished" && e.nodeId && e.output !== undefined) finished[e.nodeId] = textOf(e.output);
      hooks.onEvent?.(e);
    }
  }).run(wf, { input: {} });
  if (out.status !== "succeeded") throw new Error(`trial workflow ended ${out.status}: ${out.statusReason ?? ""}`);
  for (const id of Object.values(AGENT_IDS)) if (finished[id] === undefined) throw new Error(`no output recorded for ${id}`);
  return finished;
}
