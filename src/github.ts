import { execFileSync } from "node:child_process";
import { gitBin } from "./bin.ts";
import { redact } from "./store.ts";

export interface PullRequest {
  readonly number: number;
  readonly url: string;
}

export interface GitHubClient {
  /** Push the clone's branch. Only this client may push; the clone itself has no remote. */
  push(cloneDir: string, branch: string): Promise<void>;
  openPr(o: { head: string; base: string; title: string; body: string }): Promise<PullRequest>;
  merge(pr: number): Promise<{ merged: boolean; sha?: string }>;
}

export function repoOf(remoteUrl: string): { owner: string; repo: string } {
  const m = remoteUrl.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!m) throw new Error("not a GitHub remote");
  return { owner: m[1] as string, repo: m[2] as string };
}

/** Read the saved GitHub login from git's credential helper. Called only right before a GitHub call. */
export function tokenFromGit(run: (input: string) => string = (input) => execFileSync(gitBin(), ["credential", "fill"], { input, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })): string {
  const out = run("protocol=https\nhost=github.com\n\n");
  const m = out.match(/^password=(.+)$/m);
  if (!m?.[1]) throw new Error("git credential fill returned no GitHub password");
  return m[1];
}

export interface GitHubOptions {
  readonly remoteUrl: string;
  readonly token?: () => string;
  readonly fetch?: typeof fetch;
  /** Test seam for `git push`. Gets the env that carries the token; the token never appears in arguments. */
  readonly pushRunner?: (args: string[], cwd: string, env: NodeJS.ProcessEnv) => void;
}

export function githubClient(o: GitHubOptions): GitHubClient {
  const { owner, repo } = repoOf(o.remoteUrl);
  const token = o.token ?? tokenFromGit;
  const doFetch = o.fetch ?? fetch;
  async function api(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await doFetch(`https://api.github.com/repos/${owner}/${repo}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token()}`, Accept: "application/vnd.github+json", "User-Agent": "night-court", ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    let json: Record<string, unknown> = {};
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      /* empty body */
    }
    return { status: res.status, json };
  }
  const fail = (what: string, r: { status: number; json: Record<string, unknown> }): Error =>
    new Error(redact(`${what} failed: HTTP ${r.status} ${String(r.json["message"] ?? "")}`).slice(0, 300));
  return {
    async push(cloneDir, branch) {
      const basic = Buffer.from(`x-access-token:${token()}`).toString("base64");
      // The token travels in the environment, never in arguments, URLs or logs.
      const env = {
        ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraheader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
      };
      const args = ["push", `https://github.com/${owner}/${repo}.git`, `refs/heads/${branch}:refs/heads/${branch}`];
      try {
        (o.pushRunner ?? ((a, cwd, e) => void execFileSync(gitBin(), a, { cwd, env: e, stdio: "pipe" })))(args, cloneDir, env);
      } catch (e) {
        throw new Error(redact(`git push failed: ${e instanceof Error ? e.message : String(e)}`).replaceAll(basic, "[REDACTED]").slice(0, 300));
      }
    },
    async openPr(p) {
      const r = await api("POST", "/pulls", { title: p.title, head: p.head, base: p.base, body: p.body });
      if (r.status === 422) {
        // already open for this branch: reuse it instead of opening a second one
        const list = await api("GET", `/pulls?head=${owner}:${encodeURIComponent(p.head)}&state=open`);
        const first = (list.json as unknown as { number?: number; html_url?: string }[])[0];
        if (first?.number) return { number: first.number, url: String(first.html_url) };
      }
      if (r.status !== 201) throw fail("open pull request", r);
      return { number: Number(r.json["number"]), url: String(r.json["html_url"]) };
    },
    async merge(pr) {
      const r = await api("PUT", `/pulls/${pr}/merge`, { merge_method: "squash" });
      if (r.status !== 200) {
        // merged just before a crash, before that was saved: ask instead of failing forever
        const now = await api("GET", `/pulls/${pr}`);
        if (now.status === 200 && now.json["merged"] === true) return { merged: true, ...(typeof now.json["merge_commit_sha"] === "string" ? { sha: now.json["merge_commit_sha"] } : {}) };
        throw fail("merge", r);
      }
      return { merged: r.json["merged"] === true, ...(typeof r.json["sha"] === "string" ? { sha: r.json["sha"] } : {}) };
    }
  };
}
