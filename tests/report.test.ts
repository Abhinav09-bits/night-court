import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildReport, publishReport, writeReport } from "../src/report.ts";
import { renderHtml } from "../src/report-html.ts";

const w = (path: string, data: unknown) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
};

function fakeRun(root: string, withTrouble: boolean): string {
  const id = "run-fake";
  const dir = join(root, id);
  w(join(dir, "meta.json"), { runId: id, kind: "night", startedAt: "2026-01-01T00:00:00.000Z", deadlineAt: "2026-01-01T02:00:00.000Z", hours: 2, round: 2, status: "done", model: "m" });
  const ev: object[] = [
    { event: "night.started", ts: "2026-01-01T00:00:00.000Z" },
    { event: "round.finished", ts: "2026-01-01T00:10:00.000Z" },
    { event: "batch.completed", batchId: "b1", ts: "2026-01-01T00:10:00.000Z" },
    { event: "batch.completed", batchId: "b1", ts: "2026-01-01T00:20:00.000Z" },
    { event: "round.finished", ts: "2026-01-01T01:20:00.000Z" },
    { event: "night.finished", ts: "2026-01-01T02:00:00.000Z" }
  ];
  if (withTrouble) ev.splice(2, 0,
    { event: "model.call.failed", error: "HTTP 429 quota", ts: "2026-01-01T00:05:00.000Z" },
    { event: "attempt.failed", case: "c1", attempt: 1, reason: "Tirion exited with code 1", ts: "2026-01-01T00:06:00.000Z" });
  w(join(dir, "log.jsonl"), ev.map((e) => JSON.stringify(e)).join("\n") + "\n");
  w(join(dir, "batches", "b1.json"), { batchId: "b1", runs: [
    { index: 0, conditions: { tz: "UTC", delayMs: 0 }, exitCode: 0, tests: [{ name: "t", status: "passed" }] },
    { index: 1, conditions: { tz: "Asia/Tokyo", delayMs: 5 }, exitCode: 1, tests: [{ name: "t", status: "failed" }] }
  ] });
  w(join(dir, "trial", "cases", "c1.json"), {});
  w(join(dir, "trial", "c1", "result.json"), { testName: "case one", slug: "c1", verdict: { verdict: "test", reason: "reruns confirmed" } });
  w(join(dir, "trial", "cases", "c2.json"), {});
  w(join(dir, "trial", "c2", "result.json"), { testName: "case two", slug: "c2", verdict: { verdict: "needs human", reason: "cause not confirmed" } });
  w(join(dir, "trial", "cases", "c3.json"), {});
  w(join(dir, "trial", "c3", "result.json"), { testName: "case three", slug: "c3", verdict: { verdict: "hung jury", reason: "no side conceded, and a long reason that must never be cut off " + "x".repeat(300) } });
  w(join(dir, "fix", "c1", "state.json"), {
    runId: id, slug: "c1", testName: "case one", verdict: "test", humanReview: false, status: "awaiting human merge", statusReason: "PR #7 passed", attempts: 1, aiCalls: 0, updatedAt: "x",
    steps: { "a1.surgeon": { attempt: 1, exitCode: 0, durationMs: 120000 }, "a1.judge": { passed: true, testsChanged: true, reasons: [], reruns: { runs: 20, passes: 20 } }, "a1.pr": { number: 7, url: "https://example.test/pull/7" }, "a1.sonar": { status: "OK", issues: [] } }
  });
  return id;
}

describe("morning report", () => {
  it("reports only what the run files hold", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-report-"));
    try {
      const id = fakeRun(root, true);
      const file = writeReport(root, id);
      expect(file).toBe(join(root, id, "morning-report.md"));
      const text = readFileSync(file, "utf8");
      expect(text).toContain("THE NIGHT COURT TIMES");
      const html = readFileSync(join(root, id, "morning-report.html"), "utf8");
      expect(html).toContain("<h1>The Night Court Times</h1>");
      expect(html).toContain("Run run-fake");
      expect(html).toContain("Morning edition");
      expect(html).toContain("case test found guilty, fix awaits your signature");
      expect(html).toContain("waiting for you because a test file was edited");
      expect(html).toContain("x".repeat(300));
      expect(html).toContain('<span class="n">2</span><span class="l">Rounds</span>');
      expect(text).toContain("case test found guilty, fix awaits your signature");
      expect(html).toContain("1 open pull request,");
      expect(text).toContain("[PR #7](https://example.test/pull/7) — waiting for you because a test file was edited.");
      expect(text).toContain("waiting for you because a test file was edited");
      expect(text).toContain('Hung jury: "case three"');
      expect(text).toContain('Needs human: "case two"');
      expect(text).not.toContain("…");
      expect(text).toContain("x".repeat(300));
      expect(text).toContain("Rounds: 2");
      expect(text).toContain("Test runs: 2");
      expect(text).toContain("Duplicate batches: 1");
      expect(text).toContain("Longest gap between log events: 1 h 0 min");
      expect(text).toContain("**case one** — test: reruns confirmed");
      expect(text).toContain("Judge: passed (20/20 reruns)");
      expect(text).toContain("Failed attempt 1 on c1: Tirion exited with code 1");
      expect(text).toContain("Failed AI call: 1×");
      expect(text).toContain("Quota / rate limit errors among failed AI calls: 1");
      expect(text).not.toMatch(/WHAT WENT WRONG\s+- Nothing/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports the wall-clock shortfall and a detective-only night", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-report-"));
    try {
      const id = fakeRun(root, false);
      w(join(root, id, "log.jsonl"), [
        { event: "night.started", ts: "2026-01-01T00:00:00.000Z" },
        { event: "night.finished", ts: "2026-01-01T01:30:00.000Z" }
      ].map((e) => JSON.stringify(e)).join("\n") + "\n");
      expect(buildReport(root, id)).toContain("30 min below the 2 h planned. Detective only: no court or fix activity.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("HTML holds the same key numbers as the .md, and publishes a copy", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-report-"));
    try {
      const id = fakeRun(root, true);
      const file = writeReport(root, id);
      const md = readFileSync(file, "utf8");
      const html = readFileSync(join(root, id, "morning-report.html"), "utf8");
      for (const label of ["Hours", "Rounds", "Test runs", "Duplicate batches"]) {
        const m = new RegExp(`^- ${label}: (.*)$`, "m").exec(md);
        expect(m).not.toBeNull();
        const [value] = (m?.[1] ?? "").split(" (");
        expect(html).toContain(`<span class="n">${value}</span><span class="l">${label}</span>`);
      }
      for (const stampText of ["Guilty", "Hung jury", "Needs human", "Awaiting merge"]) expect(html).toContain(`<div class="stamp">${stampText}</div>`);
      expect(html).toContain('class="attention"');
      expect(html).toContain('class="corrections"');
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<img");
      const docs = join(root, "docs");
      const out = publishReport(root, id, docs);
      expect(out).toBe(join(docs, "morning-report", "index.html"));
      expect(readFileSync(out, "utf8")).toBe(html);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("themes the HTML by the IST month of the run start", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-report-"));
    try {
      const id = fakeRun(root, false);
      writeReport(root, id);
      const html = readFileSync(join(root, id, "morning-report.html"), "utf8");
      expect(html).toContain("New Year edition");
      expect(html).toContain("--accent:#1d4e89");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("has its own theme for each of the 12 months, with no images or scripts", () => {
    const front = { runId: "r", date: "d", edition: "Morning edition", status: "done", headline: "H", subhead: "S" };
    const lines = ["## NEEDS YOUR ATTENTION", "", "- fact one", ""];
    const plain = renderHtml(front, lines);
    const ribbons = ["New Year", "Valentine", "Spring", "Rain", "Summer", "Monsoon", "Monsoon", "Independence Day", "Harvest", "Halloween", "Diwali", "Christmas"];
    const accents = new Set<string>();
    for (let m = 1; m <= 12; m++) {
      const html = renderHtml({ ...front, month: m }, lines);
      expect(html).toContain(`<div class="ribbon">${ribbons[m - 1]} edition</div>`);
      expect(html.match(/<svg class="doodle/g)).toHaveLength(2);
      expect(html).toContain("@media print{.doodle{display:none}}");
      expect(html).toContain("<li>fact one</li>");
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<img");
      accents.add(/:root\{--accent:(#[0-9a-f]{6})\}main/.exec(html)?.[1] ?? "");
    }
    expect(accents.size).toBe(12);
    expect(plain).not.toContain("class=\"ribbon\"");
  });

  it("says nothing went wrong only when the log shows nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-report-"));
    try {
      const id = fakeRun(root, false);
      expect(buildReport(root, id)).toMatch(/WHAT WENT WRONG\n\n- Nothing:/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
