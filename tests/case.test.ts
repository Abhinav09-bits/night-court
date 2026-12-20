import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCases, safeReadText, summaryForAI } from "../src/case.ts";

const NAME = "intentionally flaky invoice date matches the UTC order date";

function fixture(batches: number): string {
  const root = mkdtempSync(join(tmpdir(), "nc-case-"));
  const dir = join(root, "runs", "run-x", "batches");
  mkdirSync(dir, { recursive: true });
  for (let b = 0; b < batches; b++) {
    const runs = Array.from({ length: 10 }, (_, i) => {
      const tz = ["UTC", "Asia/Tokyo"][(b + i) % 2] as string;
      const fail = tz !== "UTC";
      return {
        index: i, file: "demo-app/tests/flaky/flaky.test.ts", conditions: { tz, seed: 1, delayMs: 0, shuffleSeed: 1 }, exitCode: fail ? 1 : 0, durationMs: 1,
        tests: [
          { name: NAME, status: fail ? "failed" : "passed", durationMs: 1, ...(fail ? { message: "expected '2024-03-11' to be '2024-03-10'" } : {}) },
          { name: "always fine", status: "passed", durationMs: 1 }
        ]
      };
    });
    writeFileSync(join(dir, `b${String(b).padStart(5, "0")}.json`), JSON.stringify({ batchId: `b${b}`, runs }));
  }
  const app = join(root, "demo-app");
  mkdirSync(join(app, "tests", "flaky"), { recursive: true });
  mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(join(app, "ANSWERS.md"), "SECRET ANSWER");
  writeFileSync(join(app, "src", "orders.ts"), "export function invoiceDate(o: Date) {\n  return o.getDate();\n}\n");
  writeFileSync(
    join(app, "tests", "flaky", "flaky.test.ts"),
    `import { invoiceDate } from "../../src/orders.ts";\n\ndescribe("intentionally flaky", () => {\n  it("invoice date matches the UTC order date", () => {\n    expect(invoiceDate(new Date())).toBe("x");\n  });\n});\n`
  );
  return root;
}

describe("case builder", () => {
  it("builds one case for the flaky test only, with source and batch IDs", () => {
    const root = fixture(6);
    try {
      const cases = buildCases(join(root, "runs"), "run-x", root);
      expect(cases.map((c) => c.testName)).toEqual([NAME]);
      const c = cases[0]!;
      expect(c.totals).toMatchObject({ runs: 60, failures: 30, rate: 0.5 });
      expect(c.byTz["Asia/Tokyo"]).toEqual({ runs: 30, failures: 30 });
      expect(Object.keys(c.batchIndex).length).toBe(6);
      expect(c.testSource.startLine).toBe(4);
      expect(c.testSource.text).toContain("expect(invoiceDate");
      expect(c.relatedSource.map((s) => s.path)).toEqual(["demo-app/src/orders.ts"]);
      expect(JSON.stringify(c)).not.toContain("SECRET ANSWER");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sends a short summary even for thousands of batches", () => {
    const root = fixture(3000);
    try {
      const c = buildCases(join(root, "runs"), "run-x", root)[0]!;
      expect(Object.keys(c.batchIndex).length).toBe(3000);
      const s = JSON.stringify(summaryForAI(c));
      expect(s.length).toBeLessThan(12_000);
      expect(s).not.toContain("b2999");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never reads ANSWERS.md", () => {
    const root = fixture(1);
    try {
      expect(() => safeReadText(root, "demo-app/ANSWERS.md")).toThrow(/ANSWERS/);
      expect(() => safeReadText(root, "../etc/passwd")).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
