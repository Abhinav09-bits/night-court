import { join } from "node:path";
import { resumeCourt, startCourt } from "./court.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const cwd = process.cwd();
const opts = { cwd, runsRoot: arg("runs-dir") ?? join(cwd, "runs") };
const cmd = process.argv[2];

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
} else {
  console.error("usage: court --hours N | resume [--run-id ID]");
  process.exit(2);
}
