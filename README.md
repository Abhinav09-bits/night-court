# Night Court

**An overnight crew that finds flaky tests, puts them on trial, fixes them, and leaves you a newspaper in the morning.**

You start it before bed. It hunts flaky tests, argues each one in a mock court, has a coding agent repair the guilty ones, checks the repair with plain code and SonarQube, and opens a pull request. You wake up to one report and one PR to sign.

## Hackathon submission

| What | Where |
|---|---|
| Demo video | [YouTube](https://youtu.be/nVQf1ujUAM8?si=xczgx2tlUZKpUqmb) |
| Morning report (newspaper) | [Live page](https://abhinav09-bits.github.io/night-court/morning-report/) · [Markdown](runs/run-20261222T110300Z/morning-report.md) |
| Log of the 6-hour unattended run | [runs/run-20261222T110300Z/log.jsonl](runs/run-20261222T110300Z/log.jsonl) |
| Run summary (6.65 h, 56,700 test runs, 0 duplicates) | [summary.json](runs/run-20261222T110300Z/summary.json) |
| SonarQube Cloud quality gate (main) | [Abhinav09-bits_night-court](https://sonarcloud.io/summary/overall?id=Abhinav09-bits_night-court&branch=main) |
| Fixes the agents opened (Tirion as Surgeon) | [Pull requests](https://github.com/Abhinav09-bits/night-court/pulls?q=is%3Apr) |
| First real fix: 200/200 reruns, SonarQube passed | [PR #1](https://github.com/Abhinav09-bits/night-court/pull/1) |
| Pull-the-plug tests | [crash-recovery](tests/crash-recovery.test.ts) · [crash-midbatch](tests/crash-midbatch.test.ts) |
| Every prompt given to Tirion | [docs/tirion-prompts](docs/tirion-prompts) |
| The flaky test Night Court found in its own code | [docs/our-own-flaky-test.md](docs/our-own-flaky-test.md) |
| AI tools besides Tirion | Claude (planning), Gemini via Omega (agents' model) |

- Morning report (real run): https://abhinav09-bits.github.io/night-court/morning-report/

## What a real night looked like

Run `run-20261221T205853Z` (6 h planned, 5.96 h actual, from `runs/run-20261221T205853Z/morning-report.md`):

- 1568 rounds, 4704 batches, 47,040 test runs, 0 duplicate batches.
- 3 flaky tests tried. The ledger test was found guilty; two cases went to "needs human" because the prosecutor's cause was not confirmed by reruns.
- Attempt 1 on the ledger test failed (a refused action fails the attempt). Attempt 2 passed all 200 reruns and the SonarQube gate, and opened [PR #3](https://github.com/Abhinav09-bits/night-court/pull/3). It waits for a person because a test file was edited.
- Earlier runs produced PRs #1 and #2, both merged.

## Agent flow

```mermaid
flowchart TD
    D[Detective: run demo tests in batches, vary order, timezone, seed, delay] --> T[Trial]
    T --> P[Prosecutor agent - Omega]
    T --> F[Defender agent - Omega]
    P --> V[Verdict: plain code reruns the claims]
    F --> V
    V -->|guilty| S[Surgeon: Tirion edits a clone]
    V -->|hung jury / needs human| H[Human]
    S --> J[Judge: diff rules, typecheck, 200 reruns]
    J -->|fail| C[Clerk agent - Omega: next-attempt instructions]
    C --> S
    J -->|pass| PR[GitHub pull request]
    PR --> Q[SonarQube quality gate]
    Q -->|fail| C
    Q -->|pass| M{Test edited or hung jury?}
    M -->|yes| H
    M -->|no| G[Merge]
    S -->|3 attempts failed| H
    G --> R[Morning report: .md and .html]
    H --> R
```

## How we used the tools

- **Omega** (`@future-agi/omega-core`): every stage is an `AgentWorkflowRunner` workflow with handoff edges. The Prosecutor, Defender and Clerk are Omega agents returning validated JSON; the Surgeon and the batches are workflow tool steps. A per-case cap limits AI calls (default 10).
- **Tirion**: the Surgeon. It runs headless (`--prompt-permission-mode fail-on-ask`, no network) in a fresh sparse clone of latest `main` that has no git remote and no `demo-app/ANSWERS.md`, with a scrubbed environment. A 20 minute timeout applies. Exit 75 (connection lost) retries the same prompt without using up an attempt.
- **SonarQube Cloud**: the gate on each PR. It must say `OK` with no new issues. No result in 15 minutes counts as not passed.
- The verdict and the Judge are plain code, not AI: cause reruns, a check that the quoted line is real, a concession rule, diff rules that reject weakened assertions, typecheck, and 200 reruns (half under the worst failing conditions) that must all pass.

## Pull the plug: resume and safety rules

- Each batch result is written atomically (temp file + rename) **before** `batch.completed` is logged. A valid file on disk means that batch is skipped on resume.
- Workflow checkpoints are saved to `runs/<run-id>/checkpoint.json`; per-case fix state lives in `runs/<run-id>/fix/<case>/state.json`, and a finished step is never repeated.
- `log.jsonl` is append-only with real timestamps and a separate `seq`; a torn last line is tolerated. Secrets are redacted before writing.
- `npm run night:resume` continues the same run with the original deadline and model. Tests SIGKILL a run mid-batch, mid-trial and mid-fix and check that nothing ran twice.
- The crew never reads `demo-app/ANSWERS.md`. Hung juries and any test-file edit are never auto-merged. Three failed attempts end in "needs human".
- A failed service call is logged and backed off; other work carries on. A 429 asking for more than 2 minutes blocks that model until the retry time (`runs/quota.json`).

## Run it

Needs Node >= 22.18, the `tirion` CLI on your PATH, a `GEMINI_API_KEY` (env or `.env`), and git credentials that can push and open PRs on the repo (the token is read via `git credential fill`).

```
npm install
npm run night -- --hours 6        # detective + trial + fix until the deadline
npm run night:resume              # after a kill
npm run report -- --run <run-id>  # rebuild morning-report.md / .html
npm test                          # main suite
npm run test:flaky                # the intentionally flaky demo tests
```

Separate stages: `court`, `trial`, `rejudge`, `fix` (see `package.json`). `--model` picks the Gemini model; the default is `gemini-3.8-flash`. Keep the machine awake: the deadline is counted on a clock that can stop during sleep.

## Honest limitations

- Built and run against one small demo app (`demo-app/`) with planted flaky tests, not a real codebase.
- Of three flaky tests in the latest run, one got a fix PR; two ended as "needs human". The first Tirion attempt failed on a refused action.
- `night` merges PRs that pass every check and need no human review; `npm run fix` merges only with `--allow-merge`. PR #3 still needs a person.
- The SonarQube gate and GitHub PRs need network access and credentials; the Surgeon itself has no network.
- Cost is an estimate read from Tirion session metadata.
- `runs/` logs are committed as proof; bulky batch and trial files stay local.

## AI tools used

Tirion and Claude for planning. Gemini for the Omega agents.

License: MIT.
