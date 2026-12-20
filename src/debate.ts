import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  type AgentSpec,
  type AgentWorkflow,
  type AgentWorkflowStreamEvent,
  type JsonObject,
  type ModelProvider
} from "@future-agi/omega-core";
import { AGENT_IDS, agentSpecs, trialWorkflow } from "./agents.ts";

export interface DebateHooks {
  onEvent?(e: AgentWorkflowStreamEvent): void;
}

/** One bounded repair: ask the model to turn a bad reply into valid JSON of the original agent's required shape. */
export async function runRepair(provider: ModelProvider, originalAgentId: string, raw: string, problem: string, hooks: DebateHooks = {}): Promise<string> {
  const original = agentSpecs(provider.id).find((s) => s.id === originalAgentId);
  if (!original) throw new Error(`unknown agent ${originalAgentId}`);
  const repairId = `${originalAgentId}-repair`;
  const spec = { id: repairId, name: `Repair for ${originalAgentId}`, instructions: "You repair malformed replies. Return ONE valid JSON object in the required shape and nothing else. Keep the original meaning; do not add new facts.", model: provider.id, temperature: 0 } as AgentSpec;
  const wf: AgentWorkflow = {
    id: `repair.${repairId}`,
    name: `Repair ${originalAgentId}`,
    entryNodeIds: [repairId],
    outputNodeId: repairId,
    nodes: [{ id: repairId, kind: "agent", config: { agentId: repairId, input: `Required format (the original instructions):\n${original.instructions}\n\nThe reply to repair:\n${raw}\n\nWhat is wrong with it: ${problem}` } }],
    edges: []
  };
  let text: string | undefined;
  const out = await new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ providers: new ProviderRegistry().register(provider) }),
    agents: [spec],
    journal: false,
    onEvent: (e) => {
      if (e.kind === "workflow.step.finished" && e.output !== undefined) text = textOf(e.output);
      hooks.onEvent?.(e);
    }
  }).run(wf, { input: {} });
  if (out.status !== "succeeded" || text === undefined) throw new Error(`repair workflow ended ${out.status}`);
  return text;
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
