import { describe, expect, it } from "vitest";
import { AGENT_IDS, parseArgument, parseRebuttal } from "../src/agents.ts";
import { runDebate } from "../src/debate.ts";
import { fakeModel, GOOD_ARGUMENT } from "./fake-model.ts";

describe("argument parsing", () => {
  const good = JSON.stringify(GOOD_ARGUMENT("a.ts", 3, "x"));
  it("accepts valid JSON, with or without a code fence", () => {
    expect(parseArgument(good).ok).toBe(true);
    expect(parseArgument("```json\n" + good + "\n```").ok).toBe(true);
  });
  it("rejects bad shapes with a reason", () => {
    expect(parseArgument("not json")).toMatchObject({ ok: false });
    const bad = GOOD_ARGUMENT("a.ts", 3, "x");
    expect(parseArgument(JSON.stringify({ ...bad, fault: { ...bad.fault, line: 0 } }))).toMatchObject({ ok: false });
    expect(parseArgument(JSON.stringify({ ...bad, cause: { ...bad.cause, failConditions: [{ tz: "Mars/Base", delayMs: 0 }] } }))).toMatchObject({ ok: false });
    expect(parseArgument(JSON.stringify({ ...bad, cause: { ...bad.cause, passConditions: [] } }))).toMatchObject({ ok: false });
  });
  it("parses rebuttals", () => {
    expect(parseRebuttal('{"concede":true,"reason":"they are right"}')).toMatchObject({ ok: true, value: { concede: true } });
    expect(parseRebuttal('{"concede":"yes","reason":"x"}')).toMatchObject({ ok: false });
  });
});

describe("debate through omega's workflow", () => {
  it("runs four turns in order, each seeing the transcript so far", async () => {
    const model = fakeModel((agent) => `reply-from-${agent}`);
    const events: string[] = [];
    const out = await runDebate(model, "t", { test: "demo", marker: "CASE-SUMMARY-MARKER" }, { onEvent: (e) => { if (e.kind === "workflow.step.started" && e.nodeId) events.push(e.nodeId); } });
    expect(Object.keys(out).sort()).toEqual(Object.values(AGENT_IDS).sort());
    expect(out[AGENT_IDS.defenderRebuttal]).toBe("reply-from-defender-rebuttal");
    expect(events).toEqual([AGENT_IDS.prosecutorOpening, AGENT_IDS.defenderOpening, AGENT_IDS.prosecutorRebuttal, AGENT_IDS.defenderRebuttal]);
    expect(model.requests.map((r) => String(r.agent.id))).toEqual(events);
    const seen = (i: number) => JSON.stringify(model.requests[i]?.messages);
    expect(seen(0)).toContain("CASE-SUMMARY-MARKER");
    expect(seen(1)).toContain("reply-from-prosecutor-opening");
    expect(seen(3)).toContain("reply-from-defender-opening");
  });
});
