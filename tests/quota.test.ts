import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ModelRequest } from "@future-agi/omega-core";
import { createGeminiProvider } from "../src/model.ts";
import { startNight } from "../src/night.ts";
import { quotaGate, QuotaBlockedError } from "../src/quota.ts";

const body = (retryDelay: string) =>
  JSON.stringify(
    [{ error: { code: 429, message: `You exceeded your current quota, please check your plan and billing details. ${"x".repeat(600)}`, details: [
      { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaDimensions: { location: "global", model: "gemini-3.8-flash" }, quotaValue: "20" }] },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }
    ] } }],
    null,
    2
  );

const request = { agent: { id: "a", name: "a", instructions: "i", model: "gemini-3.7-flash" }, messages: [{ role: "user", content: "hi" }] } as unknown as ModelRequest;

function setup(retryDelay: string) {
  const root = mkdtempSync(join(tmpdir(), "nc-quota-"));
  const sent = { count: 0 };
  const provider = createGeminiProvider({
    model: "gemini-3.7-flash",
    apiKey: "k",
    sleep: async () => {},
    fetch: (async () => (sent.count++, new Response(body(retryDelay), { status: 429, headers: { "content-type": "application/json" } }))) as typeof fetch
  });
  return { root, file: join(root, "quota.json"), sent, provider };
}

describe("quota gate", () => {
  it("sends one request for a long 429, then none until the retry time, also after a restart", async () => {
    const { root, file, sent, provider } = setup("49619s");
    try {
      let t = 1_000_000;
      const clocks = { wall: () => t, mono: () => t };
      const gate = quotaGate(file, clocks);
      await expect(gate.wrap(provider, "gemini-3.7-flash").generate(request)).rejects.toThrow(/429/);
      expect(sent.count).toBe(1);
      await expect(gate.wrap(provider, "gemini-3.7-flash").generate(request)).rejects.toThrow(QuotaBlockedError);
      expect(sent.count).toBe(1);
      const restarted = quotaGate(file, clocks);
      expect(restarted.blockedUntil("gemini-3.7-flash")).toBe(1_000_000 + 49_619_000);
      expect(restarted.blockedUntil("gemini-3.8-flash")).toBeDefined(); // the quota the error names
      expect(restarted.blockedUntil("gemini-3.5-flash-lite")).toBeUndefined();
      t += 49_619_000;
      expect(restarted.blockedUntil("gemini-3.7-flash")).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not block on a short retry delay", async () => {
    const { root, file, provider } = setup("20s");
    try {
      const gate = quotaGate(file);
      await expect(gate.wrap(provider, "gemini-3.7-flash").generate(request)).rejects.toThrow(/429/);
      expect(gate.blockedUntil("gemini-3.7-flash")).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("makes the night skip trials, logging it once", async () => {
    const root = mkdtempSync(join(tmpdir(), "nc-quota-night-"));
    try {
      const test = "t.test.ts";
      writeFileSync(join(root, test), '  it("flaky one", () => {\n  });\n');
      const batches = join(root, "runs", "run-q", "batches");
      mkdirSync(batches, { recursive: true });
      const runs = [false, true].map((fail, index) => ({
        index, file: test, conditions: { tz: "UTC", seed: 1, delayMs: 0, shuffleSeed: 1 }, exitCode: 0, durationMs: 1,
        tests: [{ name: "flaky one", status: fail ? "failed" : "passed", durationMs: 1 }]
      }));
      writeFileSync(join(batches, "b1.json"), JSON.stringify({ batchId: "b1", runs }));
      const until = Date.now() + 3_600_000;
      const never = (): never => {
        throw new Error("must not be called");
      };
      await startNight(
        { cwd: root, runsRoot: join(root, "runs"), maxLoops: 3, provider: never, fixer: never, quotaBlockedUntil: () => until, detective: async (m) => void m.round++, sleep: async () => {} },
        { hours: 1, runId: "run-q", files: [test] }
      );
      const events = readFileSync(join(root, "runs", "run-q", "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
      expect(events).toEqual(["night.started", "night.trials_paused", "night.finished"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
