# Night Court

An overnight flaky-test crew. **Milestone 1: detective + crash recovery** (no LLM calls).

The detective runs each demo-app test file in batches of 10 runs, shuffling test order and varying
timezone, seed and delay, and records per-test results (conditions, exit code, duration, failure message).

## Run

```
npm install
npm run court -- --hours 6     # rounds repeat until the deadline
npm run court:resume           # continue the unfinished round with the original deadline
npm test                       # main CI suite (excludes intentionally flaky tests)
npm run test:flaky             # the intentionally flaky demo tests
```

## How it works

- Each round is one `@future-agi/omega-core` `AgentWorkflowRunner` workflow; each batch is one tool step.
- Batch IDs are stable: `<run-id>.r<round>.<file>.b<index>`.
- Each batch result is written atomically (temp file + rename) to `runs/<run-id>/batches/<id>.json` **before** `batch.completed` is logged. A valid result on disk means the batch is skipped.
- Every `workflow.checkpointed` event is saved to `runs/<run-id>/checkpoint.json` (temp file + rename).
- `runs/<run-id>/log.jsonl` is append-only, with real timestamps. Credential-like text is redacted before it is written. `runs/` is committed as proof.
- The crew never reads `demo-app/ANSWERS.md`; discovery lists only `demo-app/tests`.

`tests/crash-recovery.test.ts` SIGKILLs a run mid-way, resumes it, and checks no completed batch ran twice.

License: MIT.

## The night run

```
npm run night -- --hours 6
npm run night:resume        # after a kill: same run, same deadline
```

One run folder and one `log.jsonl`. It repeats a Detective round, a trial for each new flaky test and the fix loop for each verdict that allows a fix, until the deadline. It merges pull requests that pass every check; hung juries and test edits wait for you. A failed service call is logged, waits with backoff, and the other work carries on. A 429 that asks for more than 2 minutes blocks that model until then (saved in `runs/quota.json`): no call is sent and trials are skipped. Pick the model with `--model`; a resume keeps it. Keep the machine awake: the deadline is counted on a clock that can stop during sleep.
