import { describe, expect, it } from "vitest";
import { githubClient, repoOf, tokenFromGit } from "../src/github.ts";
import { defaultProjectKey, sonarClient, waitForGate } from "../src/sonar.ts";
import { fakeSonar } from "./fakes.ts";

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

describe("sonar client", () => {
  it("derives the project key and reads gate and issues without a token", async () => {
    expect(defaultProjectKey("https://github.com/Abhinav09-bits/night-court.git")).toBe("Abhinav09-bits_night-court");
    const urls: string[] = [];
    const headers: unknown[] = [];
    const c = sonarClient({
      projectKey: "o_r",
      fetch: (async (url: string, init?: { headers?: unknown }) => {
        urls.push(String(url));
        headers.push(init?.headers);
        if (String(url).includes("project_status")) return json(200, { projectStatus: { status: "ERROR" } });
        return json(200, { issues: [{ key: "k", rule: "ts:S1", severity: "MAJOR", message: "m", component: "o_r:src/a.ts", line: 4 }] });
      }) as typeof fetch
    });
    expect(await c.gate(7)).toBe("ERROR");
    expect(await c.newIssues(7)).toEqual([{ key: "k", rule: "ts:S1", severity: "MAJOR", message: "m", file: "src/a.ts", line: 4 }]);
    expect(urls[0]).toContain("pullRequest=7");
    expect(headers[0]).toEqual({});
  });
  it("404 is no result; waiting past the limit without a result is not a pass", async () => {
    const c = sonarClient({ projectKey: "o_r", fetch: (async () => json(404, {})) as typeof fetch });
    expect(await c.gate(1)).toBe("NO_RESULT");
    let t = 0;
    const r = await waitForGate(fakeSonar({ gate: "NO_RESULT" }), 1, { timeoutMs: 100, pollMs: 40, now: () => t, sleep: async (ms) => void (t += ms) });
    expect(r.status).toBe("NO_RESULT");
    expect(r.polls).toBe(4);
  });
  it("returns as soon as the gate has a result", async () => {
    let n = 0;
    const r = await waitForGate(fakeSonar({ gate: () => (++n < 3 ? "NO_RESULT" : "OK") }), 1, { sleep: async () => {} });
    expect(r).toMatchObject({ status: "OK", polls: 3 });
  });
});

describe("github client", () => {
  it("parses the remote and the credential helper output", () => {
    expect(repoOf("https://github.com/a/b.git")).toEqual({ owner: "a", repo: "b" });
    expect(tokenFromGit(() => "protocol=https\nhost=github.com\nusername=u\npassword=ghp_secretsecretsecret1\n")).toBe("ghp_secretsecretsecret1");
  });
  it("opens a PR and merges with the token only in headers; push keeps it out of arguments", async () => {
    const seen: { url: string; method: string; auth: string }[] = [];
    const gh = githubClient({
      remoteUrl: "https://github.com/a/b.git",
      token: () => "ghp_secretsecretsecret1",
      fetch: (async (url: string, init: { method: string; headers: Record<string, string> }) => {
        seen.push({ url: String(url), method: init.method, auth: init.headers["Authorization"] ?? "" });
        return init.method === "POST" ? json(201, { number: 9, html_url: "https://github.com/a/b/pull/9" }) : json(200, { merged: true, sha: "s" });
      }) as typeof fetch,
      pushRunner: (args, _cwd, env) => {
        expect(args.join(" ")).not.toContain("ghp_");
        expect(args.join(" ")).not.toContain("x-access-token");
        expect(env["GIT_CONFIG_GLOBAL"]).toBe("/dev/null");
        expect(env["GIT_CONFIG_VALUE_0"]).toContain("Authorization: Basic");
      }
    });
    await gh.push("/clone", "br");
    expect(await gh.openPr({ head: "br", base: "main", title: "t", body: "b" })).toEqual({ number: 9, url: "https://github.com/a/b/pull/9" });
    expect(await gh.merge(9)).toEqual({ merged: true, sha: "s" });
    expect(seen.map((s) => `${s.method} ${s.url.split("/repos/a/b")[1]}`)).toEqual(["POST /pulls", "PUT /pulls/9/merge"]);
    expect(seen.every((s) => s.auth === "Bearer ghp_secretsecretsecret1")).toBe(true);
  });
  it("redacts the token from errors", async () => {
    const gh = githubClient({ remoteUrl: "https://github.com/a/b.git", token: () => "t", fetch: (async () => json(403, { message: "bad token ghp_abcdefghijklmnopqrstuv" })) as typeof fetch });
    await expect(gh.merge(1)).rejects.toThrow(/\[REDACTED\]/);
  });
});
