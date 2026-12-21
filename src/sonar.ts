import type { SonarIssue } from "./fix-types.ts";

export type GateStatus = "OK" | "ERROR" | "NONE" | "NO_RESULT";

export interface SonarClient {
  /** Quality gate of a pull request's latest analysis. NO_RESULT: SonarQube has not analysed it (yet). */
  gate(pullRequest: number): Promise<GateStatus>;
  /** Issues on the pull request's new code. */
  newIssues(pullRequest: number): Promise<SonarIssue[]>;
  /** Open issues on main for these files, so the Surgeon sees them in the prompt. */
  openIssues(files: readonly string[]): Promise<SonarIssue[]>;
}

export interface SonarOptions {
  readonly projectKey: string;
  readonly baseUrl?: string;
  /** Optional: this public project's gate and issues are readable without one. */
  readonly token?: string;
  readonly fetch?: typeof fetch;
}

/** GitHub URL -> the SonarQube Cloud project key convention "<owner>_<repo>". */
export function defaultProjectKey(remoteUrl: string): string {
  const m = remoteUrl.match(/github\.com[/:]([^/]+)\/([^/.]+)/);
  if (!m) throw new Error("cannot derive a SonarQube project key from the git remote");
  return `${m[1]}_${m[2]}`;
}

interface RawIssue {
  key?: string;
  rule?: string;
  severity?: string;
  message?: string;
  component?: string;
  line?: number;
}

export function sonarClient(o: SonarOptions): SonarClient {
  const base = o.baseUrl ?? "https://sonarcloud.io";
  const doFetch = o.fetch ?? fetch;
  async function get(path: string, params: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
    const url = `${base}${path}?${new URLSearchParams(params)}`;
    const res = await doFetch(url, { headers: o.token ? { Authorization: `Bearer ${o.token}` } : {} });
    const body = res.ok ? ((await res.json()) as Record<string, unknown>) : {};
    return { status: res.status, body };
  }
  const prefix = `${o.projectKey}:`;
  const trim = (i: RawIssue): SonarIssue => ({
    key: String(i.key),
    rule: String(i.rule),
    severity: String(i.severity),
    message: String(i.message),
    file: String(i.component ?? "").replace(prefix, ""),
    ...(typeof i.line === "number" ? { line: i.line } : {})
  });
  async function issues(params: Record<string, string>): Promise<SonarIssue[]> {
    const out: SonarIssue[] = [];
    for (let p = 1; p <= 5; p++) {
      const r = await get("/api/issues/search", { componentKeys: o.projectKey, resolved: "false", ps: "100", p: String(p), ...params });
      if (r.status !== 200) throw new Error(`SonarQube issues request failed: HTTP ${r.status}`);
      const page = (r.body["issues"] as RawIssue[] | undefined) ?? [];
      out.push(...page.map(trim));
      if (page.length < 100) break;
    }
    return out;
  }
  return {
    async gate(pr) {
      const r = await get("/api/qualitygates/project_status", { projectKey: o.projectKey, pullRequest: String(pr) });
      if (r.status === 404) return "NO_RESULT";
      if (r.status !== 200) throw new Error(`SonarQube gate request failed: HTTP ${r.status}`);
      const s = (r.body["projectStatus"] as { status?: string } | undefined)?.status;
      return s === "OK" || s === "ERROR" ? s : s === "NONE" ? "NONE" : "NO_RESULT";
    },
    newIssues: (pr) => issues({ pullRequest: String(pr) }),
    openIssues: async (files) => (files.length === 0 ? [] : issues({ branch: "main", components: files.map((f) => `${o.projectKey}:${f}`).join(",") }))
  };
}

export interface WaitOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Monotonic milliseconds; the laptop's wall clock can jump. */
  readonly now?: () => number;
}

export const SONAR_WAIT_MS = 15 * 60_000;

/** Wait for a gate result. No result before the timeout is NOT passed. */
export async function waitForGate(c: SonarClient, pr: number, o: WaitOptions = {}): Promise<{ status: GateStatus; waitedMs: number; polls: number }> {
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const t0 = now();
  let polls = 0;
  for (;;) {
    polls++;
    let status: GateStatus = "NO_RESULT";
    try {
      status = await c.gate(pr);
    } catch {
      /* a failed poll is no result; try again until the deadline */
    }
    const waited = now() - t0;
    if (status === "OK" || status === "ERROR") return { status, waitedMs: Math.round(waited), polls };
    if (waited >= (o.timeoutMs ?? SONAR_WAIT_MS)) return { status: "NO_RESULT", waitedMs: Math.round(waited), polls };
    await sleep(o.pollMs ?? 20_000);
  }
}
