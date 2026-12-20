import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";

export interface FakeModel extends ModelProvider {
  readonly requests: ModelRequest[];
}

/** A fake model at omega's provider seam: replies by agent id, records every request. */
export function fakeModel(reply: (agentId: string, call: number) => string, id = "fake-model"): FakeModel {
  const requests: ModelRequest[] = [];
  return {
    id,
    supports: ["text"],
    requests,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      requests.push(request);
      return { content: reply(String(request.agent.id), requests.length) };
    }
  } as FakeModel;
}

export const GOOD_ARGUMENT = (file: string, line: number, quote: string, ids: string[] = ["b1"]) => ({
  cause: {
    failConditions: [{ tz: "Asia/Tokyo", delayMs: 0 }],
    passConditions: [{ tz: "UTC", delayMs: 0 }],
    explanation: "depends on timezone",
    evidenceBatchIds: ids
  },
  fault: { file, line, quote, explanation: "this line" }
});
