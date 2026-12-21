import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const T = "demo-app/tests/flaky/flaky.test.ts";
const A = "demo-app/src/orders.ts";
const g = (cwd: string, ...a: string[]): string => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "nc-night-"));
  const work = join(root, "work");
  mkdirSync(join(work, "demo-app", "src"), { recursive: true });
  mkdirSync(join(work, "demo-app", "tests", "flaky"), { recursive: true });
  writeFileSync(join(work, A), "export const invoiceDate = 0;\n");
  writeFileSync(join(work, T), 'import { invoiceDate } from "../../src/orders.ts";\n\n  it("invoice date", () => {\n    x(invoiceDate);\n  });\n');
  g(work, "init", "-q", "-b", "main");
  g(work, "config", "user.name", "t");
  g(work, "config", "user.email", "t@t");
  g(work, "add", ".");
  g(work, "commit", "-q", "-m", "base");
  g(root, "clone", "-q", "--bare", work, join(root, "origin.git"));
  const batches = join(root, "runs", "run-x", "batches");
  mkdirSync(batches, { recursive: true });
  const runs = [false, true].map((fail, index) => ({
    index, file: T, conditions: { tz: fail ? "Asia/Tokyo" : "UTC", seed: 1, delayMs: 0, shuffleSeed: 1 }, exitCode: fail ? 1 : 0, durationMs: 1,
    tests: [{ name: "invoice date", status: fail ? "failed" : "passed", durationMs: 1 }]
  }));
  writeFileSync(join(batches, "b1.json"), JSON.stringify({ batchId: "b1", round: 0, file: T, runs }));
  return root;
}

/** Run the child to the end, or SIGKILL it (and its group) once it reaches the point it hangs at. */
function child(root: string, mode: "start" | "resume", hang: string): Promise<{ code: number | null; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [join(process.cwd(), "tests", "night-child.ts"), root, mode, hang], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += String(d)));
    const watch = setInterval(() => {
      if (hang !== "none" && existsSync(join(root, `hung-${hang}`))) process.kill(-(p.pid as number), "SIGKILL");
    }, 50);
    p.on("close", (code) => {
      clearInterval(watch);
      resolve({ code, err });
    });
  });
}

describe("night run", () => {
  it("killed during a trial and during a fix, resumes the same run and repeats nothing finished", async () => {
    const root = fixture();
    try {
      const run = join(root, "runs", "run-x");
      const meta = () => JSON.parse(readFileSync(join(run, "meta.json"), "utf8"));
      await child(root, "start", "trial");
      expect(existsSync(join(root, "hung-trial"))).toBe(true);
      const deadline = meta().deadlineAt;
      await child(root, "resume", "fix");
      expect(existsSync(join(root, "hung-fix"))).toBe(true);
      const end = await child(root, "resume", "none");
      expect(end, end.err).toMatchObject({ code: 0 });

      expect(meta()).toMatchObject({ status: "done", deadlineAt: deadline });
      const calls = readFileSync(join(root, "calls.txt"), "utf8").trim().split("\n").sort();
      expect(calls).toEqual(["merge", "model defender-opening", "model defender-rebuttal", "model prosecutor-opening", "model prosecutor-rebuttal", "openPr", "push", "tirion"]);
      const ev = readFileSync(join(run, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { event: string; seq: number });
      expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
      const count = (name: string) => ev.filter((e) => e.event === name).length;
      expect([count("night.started"), count("night.resumed"), count("night.finished"), count("verdict")]).toEqual([1, 2, 1, 1]);
      expect(existsSync(join(run, "trial", "log.jsonl"))).toBe(false);
      expect(existsSync(join(run, "fix", "log.jsonl"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
