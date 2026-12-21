import type { GitHubClient, PullRequest } from "../src/github.ts";
import type { SonarIssue } from "../src/fix-types.ts";
import type { GateStatus, SonarClient } from "../src/sonar.ts";

export interface FakeGitHub extends GitHubClient {
  readonly calls: string[];
}

export function fakeGitHub(): FakeGitHub {
  const calls: string[] = [];
  let n = 40;
  return {
    calls,
    async push(_dir, branch) {
      calls.push(`push ${branch}`);
    },
    async openPr(o): Promise<PullRequest> {
      calls.push(`openPr ${o.head}`);
      return { number: ++n, url: `https://example.test/pull/${n}` };
    },
    async merge(pr) {
      calls.push(`merge ${pr}`);
      return { merged: true, sha: "abc123" };
    }
  };
}

/** gates: result per pull request, in the order the Surgeon's attempts open them. */
export function fakeSonar(o: { gate?: GateStatus | ((pr: number) => GateStatus); issues?: SonarIssue[]; open?: SonarIssue[] } = {}): SonarClient & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async gate(pr) {
      calls.push(`gate ${pr}`);
      return typeof o.gate === "function" ? o.gate(pr) : (o.gate ?? "OK");
    },
    async newIssues(pr) {
      calls.push(`issues ${pr}`);
      return o.issues ?? [];
    },
    async openIssues(files) {
      calls.push(`open ${files.join(",")}`);
      return o.open ?? [];
    }
  };
}
