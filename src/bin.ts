import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Fixed system folders only. The PATH variable is never searched, so a writable folder on it cannot supply the program. */
const FIXED_DIRS = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];

/** Absolute path of a program found in a fixed folder (plus any `extraDirs`); throws when none holds it. */
export function resolveBin(name: string, extraDirs: readonly string[] = []): string {
  for (const dir of [...FIXED_DIRS, ...extraDirs]) {
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* not here */
    }
  }
  throw new Error(`${name} not found in ${[...FIXED_DIRS, ...extraDirs].join(", ")}`);
}

export const gitBin = (): string => resolveBin("git");

/** `NIGHT_COURT_TIRION` (an absolute path) wins, then the per-user install folder. */
export const tirionBin = (env: Record<string, string | undefined> = process.env): string =>
  env["NIGHT_COURT_TIRION"] ?? resolveBin("tirion", [join(homedir(), ".local", "bin")]);
