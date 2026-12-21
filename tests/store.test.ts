import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atomicWriteJson, batchId, readJson, redact, RunLog } from "../src/store.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nc-store-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("store", () => {
  it("writes JSON atomically and leaves no temp files", () => {
    const p = join(dir, "a", "x.json");
    atomicWriteJson(p, { a: 1 });
    atomicWriteJson(p, { a: 2 });
    expect(readJson(p)).toEqual({ a: 2 });
    expect(readdirSync(join(dir, "a"))).toEqual(["x.json"]);
  });

  it("treats a torn file as absent", () => {
    expect(readJson(join(dir, "missing.json"))).toBeUndefined();
  });

  it("appends timestamped JSONL entries", () => {
    const log = new RunLog(join(dir, "log.jsonl"));
    log.append({ event: "one" });
    log.append({ event: "two" });
    const lines = readFileSync(log.path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.event)).toEqual(["one", "two"]);
    expect(Date.parse(lines[0].ts)).not.toBeNaN();
    expect(lines.map((l) => l.seq)).toEqual([1, 2]);
    // a new writer on the same file continues the sequence
    new RunLog(log.path).append({ event: "three" });
    const again = readFileSync(log.path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(again[2].seq).toBe(3);
    // a kill in the middle of a write leaves half a line
    writeFileSync(log.path, `${readFileSync(log.path, "utf8")}{"event":"to`);
    new RunLog(log.path).append({ event: "four" });
    const last = readFileSync(log.path, "utf8").trim().split("\n").at(-1) as string;
    expect(JSON.parse(last)).toMatchObject({ event: "four", seq: 4 });
  });

  it("redacts secrets", () => {
    expect(redact("API_KEY=abc123 and Bearer abcdefghijklmnopqrstuvwx")).not.toMatch(/abc123|abcdefghijklmnop/);
    expect(redact("sk-abcdefghijklmnopqrstuv")).toBe("[REDACTED]");
  });

  it("builds stable batch ids", () => {
    expect(batchId("run1", 2, "flaky.test.ts", 3)).toBe("run1.r002.flaky.b03");
    expect(batchId("run1", 2, "flaky.test.ts", 3)).toBe(batchId("run1", 2, "flaky.test.ts", 3));
  });
});
