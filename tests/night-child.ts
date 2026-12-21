// Child process for night.test.ts: a real night loop with fake AI, Tirion, GitHub and SonarQube, so it can be killed.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";
import { fixLoop } from "../src/fixloop.ts";
import { resumeNight, startNight, type NightOptions } from "../src/night.ts";
import { fakeModel, GOOD_ARGUMENT } from "./fake-model.ts";
import { fakeGitHub, fakeSonar } from "./fakes.ts";

const [root, mode, hang] = process.argv.slice(2) as [string, "start" | "resume", string];
const work = join(root, "work");
const record = (what: string): void => appendFileSync(join(root, "calls.txt"), `${what}\n`);
const stop = (): Promise<never> => {
  writeFileSync(join(root, `hung-${hang}`), "");
  setInterval(() => {}, 1000);
  return new Promise<never>(() => {});
};

const T = "demo-app/tests/flaky/flaky.test.ts";
const A = "demo-app/src/orders.ts";
let asked = 0;
const inner = fakeModel((agentId) => {
  if (agentId.endsWith("rebuttal")) return JSON.stringify({ concede: agentId.startsWith("prosecutor"), reason: "r" });
  const [file, line, quote] = agentId.startsWith("prosecutor") ? [T, 4, "    x(invoiceDate);"] : [A, 1, "export const invoiceDate = 0;"];
  return JSON.stringify(GOOD_ARGUMENT(file as string, line as number, quote as string, ["b1"]));
});
const model: ModelProvider = {
  ...inner,
  async generate(request: ModelRequest) {
    if (hang === "trial" && ++asked === 3) return stop();
    const res = await inner.generate(request);
    record(`model ${String(request.agent.id)}`);
    return res;
  }
};

const gh = fakeGitHub();
const sonar = fakeSonar();
const options: NightOptions = {
  cwd: work,
  runsRoot: join(root, "runs"),
  maxLoops: 2,
  provider: () => model,
  detective: async (meta) => void meta.round++,
  rerun: () => async (cond) => cond.tz === "Asia/Tokyo",
  fixer: () =>
    fixLoop({
      source: `file://${join(root, "origin.git")}`,
      cloneRoot: join(root, "clones"),
      clerkModel: model,
      github: {
        push: async (dir, branch) => (record("push"), gh.push(dir, branch)),
        openPr: async (o) => (record("openPr"), gh.openPr(o)),
        merge: async (pr) => (record("merge"), gh.merge(pr))
      },
      sonar: { ...sonar, gate: async (pr) => (hang === "fix" ? stop() : sonar.gate(pr)) },
      tirion: async (req) => {
        record("tirion");
        writeFileSync(join(req.cloneDir, A), "export const invoiceDate = 1;\n");
        writeFileSync(req.resultFile, "{}");
        return { exitCode: 0 };
      },
      command: async () => ({ code: 0, output: "" }),
      once: async () => false,
      judgeRuns: 4,
      allowMerge: true
    })
};

if (mode === "start") await startNight(options, { hours: 1, runId: "run-x", files: [T] });
else await resumeNight(options);
