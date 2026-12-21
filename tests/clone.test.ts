import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cloneEnv, commitAll, prepareClone } from "../src/clone.ts";

const g = (cwd: string, ...a: string[]): string => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

function origin(root: string): string {
  const work = join(root, "work");
  mkdirSync(join(work, "demo-app"), { recursive: true });
  g(work, "init", "-q", "-b", "main");
  g(work, "config", "user.name", "t");
  g(work, "config", "user.email", "t@t");
  writeFileSync(join(work, "demo-app", "ANSWERS.md"), "SECRET ANSWERS");
  writeFileSync(join(work, "a.txt"), "one");
  g(work, "add", ".");
  g(work, "commit", "-q", "-m", "one");
  const bare = join(root, "origin.git");
  g(root, "clone", "-q", "--bare", work, bare);
  g(bare, "config", "uploadpack.allowFilter", "true");
  g(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
  // a later commit on main: the clone must start from it
  writeFileSync(join(work, "b.txt"), "two");
  g(work, "add", ".");
  g(work, "commit", "-q", "-m", "two");
  g(work, "push", "-q", bare, "main");
  return `file://${bare}`;
}

describe("prepareClone", () => {
  it("clones the latest main, hides ANSWERS.md, has a case branch and no remote", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-clone-"));
    try {
      const source = origin(root);
      const c = prepareClone({ source, cloneRoot: join(root, "clones"), runId: "run-x", slug: "invoice-date" });
      expect(existsSync(join(c.dir, "a.txt"))).toBe(true);
      expect(existsSync(join(c.dir, "b.txt"))).toBe(true); // latest main
      expect(existsSync(join(c.dir, "demo-app", "ANSWERS.md"))).toBe(false);
      expect(g(c.dir, "remote")).toBe("");
      expect(g(c.dir, "branch", "--show-current")).toBe("night-court/run-x/invoice-date");
      expect(c.baseSha).toBe(g(c.dir, "rev-parse", "main"));
      expect(c.dir.startsWith(process.cwd())).toBe(false);
      // reuse keeps the branch; a plain call starts over from main
      writeFileSync(join(c.dir, "mark.txt"), "x");
      expect(prepareClone({ source, cloneRoot: join(root, "clones"), runId: "run-x", slug: "invoice-date", reuse: true }).reused).toBe(true);
      expect(existsSync(join(c.dir, "mark.txt"))).toBe(true);
      prepareClone({ source, cloneRoot: join(root, "clones"), runId: "run-x", slug: "invoice-date" });
      expect(existsSync(join(c.dir, "mark.txt"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("commits and pushes from a clone that never downloaded ANSWERS.md", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-clone-"));
    try {
      const source = origin(root);
      const c = prepareClone({ source, cloneRoot: join(root, "clones"), runId: "run-x", slug: "s" });
      writeFileSync(join(c.dir, "a.txt"), "fixed");
      commitAll(c.dir, "fix");
      const head = g(c.dir, "rev-parse", "HEAD");
      commitAll(c.dir, "fix"); // a second call after a crash adds nothing
      expect(g(c.dir, "rev-parse", "HEAD")).toBe(head);
      const bare = join(root, "origin.git");
      g(c.dir, "push", "-q", bare, `refs/heads/${c.branch}:refs/heads/${c.branch}`);
      expect(g(bare, "show", `${c.branch}:a.txt`)).toBe("fixed");
      expect(g(bare, "show", `${c.branch}:demo-app/ANSWERS.md`)).toBe("SECRET ANSWERS"); // unchanged, not deleted
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives git no saved logins and strips secrets", () => {
    const env = cloneEnv({ PATH: "/bin", GITHUB_TOKEN: "t", GEMINI_API_KEY: "k", HOME: "/h" });
    expect(env["GIT_CONFIG_GLOBAL"]).toBe("/dev/null");
    expect(env["GIT_TERMINAL_PROMPT"]).toBe("0");
    expect(env["GITHUB_TOKEN"]).toBeUndefined();
    expect(env["GEMINI_API_KEY"]).toBeUndefined();
  });
});
