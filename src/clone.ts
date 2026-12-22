import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitBin } from "./bin.ts";
import { scrubbedEnv } from "./detective.ts";

/**
 * Environment for Tirion and for every check on its changes: the Detective's scrubbed environment
 * (no keys, tokens or secrets) and git cut off from the user's saved logins and prompts.
 */
export function cloneEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...scrubbedEnv(env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
}

/** Where clones live: outside the project folder. */
export const DEFAULT_CLONE_ROOT = join(tmpdir(), "night-court-clones");

/** Files the crew must never see. They are left out of the sparse checkout, and with a blob filter never downloaded. */
export const HIDDEN_PATHS = ["demo-app/ANSWERS.md"] as const;

export interface CloneOptions {
  /** Where to clone from (the project's origin URL). */
  readonly source: string;
  readonly cloneRoot?: string;
  readonly runId: string;
  readonly slug: string;
  readonly branchPrefix?: string;
  /** Keep an existing clone (and its branch) for a later attempt instead of cloning again. */
  readonly reuse?: boolean;
  /** Installed dependencies to link in (the clone has no network and no npm install). Ignored by git. */
  readonly nodeModulesFrom?: string;
}

export interface CloneInfo {
  readonly dir: string;
  readonly branch: string;
  /** The latest origin/main commit this clone started from. */
  readonly baseSha: string;
  readonly reused: boolean;
}

function git(cwd: string, args: string[]): string {
  return execFileSync(gitBin(), args, { cwd, env: cloneEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function branchFor(runId: string, slug: string, prefix = "night-court"): string {
  return `${prefix}/${runId}/${slug}`.replace(/[^A-Za-z0-9/_.-]+/g, "-").slice(0, 120);
}

/**
 * A fresh clone of the latest main: sparse checkout without ANSWERS.md, a new branch for the case,
 * and no git remote at all, so nothing in it can push.
 */
export function prepareClone(o: CloneOptions): CloneInfo {
  const dir = join(o.cloneRoot ?? DEFAULT_CLONE_ROOT, o.runId, o.slug);
  const branch = branchFor(o.runId, o.slug, o.branchPrefix);
  if (o.reuse && existsSync(join(dir, ".git"))) {
    return { dir, branch, baseSha: git(dir, ["rev-parse", "main"]), reused: true };
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  git(dir, ["clone", "--no-checkout", "--filter=blob:none", "--branch", "main", "--", o.source, "."]);
  git(dir, ["sparse-checkout", "set", "--no-cone", "/*", ...HIDDEN_PATHS.map((p) => `!/${p}`)]);
  git(dir, ["checkout", "-q", "main"]);
  const baseSha = git(dir, ["rev-parse", "HEAD"]);
  git(dir, ["checkout", "-q", "-b", branch]);
  git(dir, ["remote", "remove", "origin"]);
  // belt and braces: commits made here need an identity that is not the user's
  git(dir, ["config", "user.name", "Night Court Surgeon"]);
  git(dir, ["config", "user.email", "surgeon@night-court.invalid"]);
  if (o.nodeModulesFrom) {
    symlinkSync(o.nodeModulesFrom, join(dir, "node_modules"), "dir");
    appendFileSync(join(dir, ".git", "info", "exclude"), "\nnode_modules\n");
  }
  return { dir, branch, baseSha, reused: false };
}

/**
 * Commit everything in the clone. A plain `git commit` refuses here: the hidden file's blob was never downloaded
 * and the clone has no remote to fetch it from. `write-tree --missing-ok` keeps its tree entry without the content.
 */
export function commitAll(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  const tree = git(dir, ["write-tree", "--missing-ok"]);
  if (tree === git(dir, ["rev-parse", "HEAD^{tree}"])) return; // nothing new, or already committed before a crash
  const commit = git(dir, ["commit-tree", tree, "-p", "HEAD", "-m", message]);
  git(dir, ["update-ref", "HEAD", commit]);
}
