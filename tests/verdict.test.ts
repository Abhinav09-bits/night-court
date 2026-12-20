import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Argument, Condition } from "../src/agents.ts";
import type { FlakyCase } from "../src/case.ts";
import { scrubbedEnv } from "../src/detective.ts";
import { decide, type Rerun, type SideInput } from "../src/verdict.ts";
import { GOOD_ARGUMENT } from "./fake-model.ts";

const TEST_FILE = "demo-app/tests/flaky/flaky.test.ts";
const APP_FILE = "demo-app/src/orders.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "nc-verdict-"));
  mkdirSync(join(root, "demo-app", "tests", "flaky"), { recursive: true });
  mkdirSync(join(root, "demo-app", "src"), { recursive: true });
  writeFileSync(join(root, TEST_FILE), 'it("x", () => {\n  expect(invoiceDate(order)).toBe("2024-03-10");\n});\n');
  writeFileSync(join(root, APP_FILE), "export function invoiceDate(d: Date) {\n  return d.getDate();\n}\n");
  const c = {
    runId: "r", testName: "x", slug: "x", file: TEST_FILE,
    totals: { runs: 10, failures: 5, rate: 0.5 }, byTz: {}, byDelayMs: {}, byTzDelay: {}, errors: [],
    batchIndex: { b1: { runs: 10, failures: 5 }, b2: { runs: 10, failures: 0 } },
    testSource: { path: TEST_FILE, startLine: 1, text: "" },
    relatedSource: [{ path: APP_FILE, startLine: 1, text: "" }]
  } as unknown as FlakyCase;
  return { root, c };
}

// Tokyo fails, UTC passes.
const rerun: Rerun = async (cond: Condition) => cond.tz !== "UTC";

const prosecutorArg = (over: Partial<Argument["fault"]> = {}, ids = ["b1"]): Argument => {
  const a = GOOD_ARGUMENT(TEST_FILE, 2, 'expect(invoiceDate(order)).toBe("2024-03-10");', ids);
  return { ...a, fault: { ...a.fault, ...over } };
};
const defenderArg = (): Argument => GOOD_ARGUMENT(APP_FILE, 2, "return d.getDate();");

const side = (s: "prosecutor" | "defender", argument: Argument | undefined, concede: boolean): SideInput => ({ side: s, argument, concede });

describe("verdict", () => {
  it("defender wins when the prosecutor concedes and the defender's cause is confirmed", async () => {
    const { root, c } = setup();
    try {
      const v = await decide(root, c, side("prosecutor", prosecutorArg(), true), side("defender", defenderArg(), false), rerun);
      expect(v.verdict).toBe("app");
      expect(v.defender.cause.confirmed).toBe(true);
      expect(v.defender.cause.checks.length).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("prosecutor wins when the defender concedes", async () => {
    const { root, c } = setup();
    try {
      const v = await decide(root, c, side("prosecutor", prosecutorArg(), false), side("defender", defenderArg(), true), rerun);
      expect(v.verdict).toBe("test");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("hung jury when nobody concedes and both sides are solid; else a human when both or a bad side", async () => {
    const { root, c } = setup();
    try {
      const hung = await decide(root, c, side("prosecutor", prosecutorArg(), false), side("defender", defenderArg(), false), rerun);
      expect(hung.verdict).toBe("hung jury");
      expect(hung.humanReview).toBe(true);
      const bad = await decide(root, c, side("prosecutor", prosecutorArg({ quote: "not a real line at all" }), false), side("defender", defenderArg(), false), rerun);
      expect(bad.verdict).toBe("needs human");
      expect((await decide(root, c, side("prosecutor", prosecutorArg(), true), side("defender", defenderArg(), true), rerun)).verdict).toBe("needs human");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("needs a human when a side concedes but the other's cause is not confirmed", async () => {
    const { root, c } = setup();
    try {
      const alwaysPass: Rerun = async () => false; // the FAIL prediction never comes true
      const v = await decide(root, c, side("prosecutor", prosecutorArg(), true), side("defender", defenderArg(), false), alwaysPass);
      expect(v.verdict).toBe("needs human");
      expect(v.reason).toMatch(/not confirmed/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects made-up batch IDs and does not rerun them", async () => {
    const { root, c } = setup();
    let calls = 0;
    try {
      const counting: Rerun = async (cond, i) => { calls++; return rerun(cond, i); };
      const v = await decide(root, c, side("prosecutor", prosecutorArg({}, ["b1", "b-made-up"]), false), side("defender", defenderArg(), true), counting);
      expect(v.prosecutor.fabricatedBatchIds).toEqual(["b-made-up"]);
      expect(v.verdict).toBe("needs human");
      expect(v.prosecutor.cause.checks).toEqual([]);
      expect(calls).toBe(8); // only the defender's two conditions, four reruns each
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects a fake quote, a wrong line and a file the side may not blame", async () => {
    const { root, c } = setup();
    try {
      for (const bad of [{ quote: "this line does not exist" }, { line: 3 }, { line: 99 }, { file: APP_FILE }]) {
        const v = await decide(root, c, side("prosecutor", prosecutorArg(bad), false), side("defender", defenderArg(), true), rerun);
        expect(v.prosecutor.fault.ok).toBe(false);
        expect(v.verdict).toBe("needs human");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("needs a human when the winner has no valid argument", async () => {
    const { root, c } = setup();
    try {
      const v = await decide(root, c, side("prosecutor", undefined, false), side("defender", defenderArg(), true), rerun);
      expect(v.verdict).toBe("needs human");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("test process environment", () => {
  it("never carries the Gemini key or other credentials", () => {
    const env = scrubbedEnv({ PATH: "/bin", GEMINI_API_KEY: "secret", MY_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "s", HOME: "/h" });
    expect(env).toEqual({ PATH: "/bin", HOME: "/h" });
  });
});
