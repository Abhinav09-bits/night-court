import { join } from "node:path";
import { gitBin } from "./bin.ts";
import { resumeCourt, startCourt } from "./court.ts";
import { writeSummary } from "./summary.ts";
import { createGeminiProvider, readGeminiKey, resolveModelName } from "./model.ts";
import { runTrial } from "./trial.ts";
import { rejudgeTrial } from "./rejudge.ts";
import { execFileSync } from "node:child_process";
import { runFix } from "./fix.ts";
import { fixLoop } from "./fixloop.ts";
import { githubClient } from "./github.ts";
import { defaultProjectKey, sonarClient } from "./sonar.ts";
import { resumeNight, startNight, type NightOptions } from "./night.ts";
import { publishReport, writeReport } from "./report.ts";
import { quotaGate } from "./quota.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const cwd = process.cwd();
const opts = { cwd, runsRoot: arg("runs-dir") ?? join(cwd, "runs") };
const cmd = process.argv[2];

const originUrl = (): string => execFileSync(gitBin(), ["remote", "get-url", "origin"], { cwd, encoding: "utf8" }).trim();
const quota = quotaGate(join(opts.runsRoot, "quota.json"));
const gemini = (name: string | undefined = arg("model")) => {
  const model = resolveModelName(name);
  return quota.wrap(createGeminiProvider({ model, apiKey: readGeminiKey() }), model);
};

function realFixLoop(allowMerge: boolean, model?: string) {
  const source = originUrl();
  return fixLoop({
    source,
    nodeModulesFrom: join(cwd, "node_modules"),
    github: githubClient({ remoteUrl: source }),
    sonar: sonarClient({ projectKey: arg("sonar-project") ?? defaultProjectKey(source) }),
    clerkModel: gemini(model),
    allowMerge,
    // a night run has other work: after two waits it puts the case aside and comes back to it
    ...(cmd?.startsWith("night") ? { maxConnectionRetries: 2 } : {})
  });
}

/** A night run merges what policy allows: hung juries and test edits still wait for a person. */
const nightOptions = (): NightOptions => ({
  ...opts,
  provider: gemini,
  fixer: (model) => realFixLoop(true, model),
  quotaBlockedUntil: (model) => quota.blockedUntil(resolveModelName(model)),
  onFinished: (meta, _paths, log) => {
    const file = writeReport(opts.runsRoot, meta.runId);
    publishReport(opts.runsRoot, meta.runId, join(cwd, "docs"));
    log.append({ event: "report.written", file });
  }
});

if (cmd === "court") {
  const hours = Number(arg("hours"));
  if (!Number.isFinite(hours) || hours <= 0) {
    console.error("usage: npm run court -- --hours <positive number>");
    process.exit(2);
  }
  const files = arg("files")?.split(",");
  const meta = await startCourt(opts, { hours, ...(files ? { files } : {}), ...(arg("run-id") ? { runId: arg("run-id") as string } : {}) });
  console.log(`run ${meta.runId} finished after ${meta.round} round(s)`);
} else if (cmd === "resume") {
  const meta = await resumeCourt(opts, arg("run-id"));
  if (!meta) console.log("no unfinished run to resume");
  else console.log(`run ${meta.runId} ${meta.status} after ${meta.round} round(s)`);
} else if (cmd === "night") {
  const hours = Number(arg("hours"));
  if (!Number.isFinite(hours) || hours <= 0) {
    console.error("usage: npm run night -- --hours <positive number>");
    process.exit(2);
  }
  const meta = await startNight(nightOptions(), { hours, model: resolveModelName(arg("model")), ...(arg("run-id") ? { runId: arg("run-id") as string } : {}) });
  console.log(`night ${meta.runId} finished after ${meta.round} round(s)`);
} else if (cmd === "night-resume") {
  const meta = await resumeNight(nightOptions(), arg("run-id"));
  if (!meta) console.log("no unfinished night run to resume");
  else console.log(`night ${meta.runId} ${meta.status} after ${meta.round} round(s)`);
} else if (cmd === "summary") {
  const run = arg("run");
  if (!run) {
    console.error("usage: npm run summary -- --run <run-id>");
    process.exit(2);
  }
  const s = writeSummary(opts.runsRoot, run);
  console.log(`summary.json written for ${s.runId}: ${s.uniqueBatchesCompleted} batches, ${s.totalRuns} runs, ${s.duplicateBatches.length} duplicates`);
} else if (cmd === "report") {
  const run = arg("run");
  if (!run) {
    console.error("usage: npm run report -- --run <run-id>");
    process.exit(2);
  }
  console.log(`morning report written: ${writeReport(opts.runsRoot, run)}`);
  console.log(`published for GitHub Pages: ${publishReport(opts.runsRoot, run, join(cwd, "docs"))}`);
} else if (cmd === "trial") {
  const run = arg("run");
  if (!run) {
    console.error("usage: npm run trial -- --run <run-id> [--test <substring>] [--model <name>] [--max-calls N]");
    process.exit(2);
  }
  const provider = gemini();
  const maxCalls = arg("max-calls") ? Number(arg("max-calls")) : undefined;
  const results = await runTrial({ ...opts, runId: run, provider, ...(arg("test") ? { test: arg("test") as string } : {}), ...(maxCalls ? { maxCalls } : {}) });
  for (const r of results) console.log(`${r.testName}: ${r.verdict.verdict} - ${r.verdict.reason}`);
} else if (cmd === "rejudge") {
  const run = arg("run");
  if (!run) {
    console.error("usage: npm run rejudge -- --run <run-id> [--test <substring>]");
    process.exit(2);
  }
  const results = await rejudgeTrial({ ...opts, runId: run, ...(arg("test") ? { test: arg("test") as string } : {}) });
  for (const r of results) console.log(`${r.testName}: ${r.verdict.verdict} - ${r.verdict.reason}`);
} else if (cmd === "fix") {
  const run = arg("run");
  if (!run) {
    console.error("usage: npm run fix -- --run <run-id> [--test <substring>]");
    process.exit(2);
  }
  const results = await runFix({ ...opts, runId: run, ...(arg("test") ? { test: arg("test") as string } : {}) }, realFixLoop(process.argv.includes("--allow-merge")));
  for (const r of results) console.log(`${r.testName}: ${r.status}${r.reason ? ` - ${r.reason}` : ""}`);
} else {
  console.error("usage: night --hours N | night-resume | court --hours N | resume [--run-id ID] | summary --run ID | report --run ID | trial --run ID | rejudge --run ID | fix --run ID");
  process.exit(2);
}
