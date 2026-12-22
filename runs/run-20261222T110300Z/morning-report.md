# THE NIGHT COURT TIMES

*Run run-20261222T110300Z · model gemini-3.5-flash-lite · status: done*

## Court stumped: a human is needed

## NEEDS YOUR ATTENTION

- Needs human: "intentionally flaky routes to the east warehouse" — defender conceded but prosecutor's cause was not confirmed by the reruns
- Needs human: "intentionally flaky widget stock is still full" — both sides conceded

## The night in numbers

- Start: 22 Dec 2026 16:33 IST <small>11:03 UTC</small>
- End (last log event): 22 Dec 2026 23:11 IST <small>17:41 UTC</small>
- Hours: 6.647 (planned 7)
- Longest gap between log events: 0 min from 22 Dec 2026 20:44 IST <small>15:14 UTC</small> to 22 Dec 2026 20:44 IST <small>15:14 UTC</small>
- Rounds: 1890
- Batches completed: 5670 (5670 batch files)
- Test runs: 56700
- Duplicate batches: 0

## Court report

- **intentionally flaky routes to the east warehouse** — needs human: defender conceded but prosecutor's cause was not confirmed by the reruns
- **intentionally flaky widget stock is still full** — needs human: both sides conceded

## Surgery

- No surgery was attempted.
## WHAT WENT WRONG

- Night ran 6.647 h of wall-clock time (start to last log event), 21 min below the 7 h planned. Last court or fix activity: trial.finished at 22 Dec 2026 16:33 IST <small>11:03 UTC</small>.

## How to check every number

All paths are under runs/run-20261222T110300Z/.

- Start, hours planned: `meta.json` (`startedAt`, `hours`). End, hours, longest gap: first and last `ts` and the biggest difference between neighbouring `ts` in `log.jsonl`.
- Rounds: count of `round.finished` events in `log.jsonl`.
- Batches and duplicates: `batch.completed` events in `log.jsonl`, grouped by `batchId`; more than one per id is a duplicate. Batch files: `batches/*.json`.
- Test runs: the sum of `runs` lengths over `batches/*.json`.
- Court report: `trial/<case>/result.json` (`verdict`) and `verdict` events in `log.jsonl`.
- Surgery: `fix/<case>/state.json` (steps `aN.surgeon`, `aN.judge`, `aN.pr`, `aN.sonar`, `status`) and `fix/<case>/aN.tirion-result.json`.
- Wrong: `attempt.failed`, `model.call.failed`, `model.call.refused`, `agent.turn.failed`, `turn.invalid`, `turn.repair_failed`, `night.task_failed`, `night.task_gave_up`, `night.trials_paused`, `tirion.connection_lost` events in `log.jsonl`; refused commands from `permissions.denied` and `tools.denials` in the Tirion result files.
