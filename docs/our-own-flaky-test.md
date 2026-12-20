# Our own flaky test

## How it was found
Full suite (`npx vitest run`) run 15 times. 14 passed, run 3 failed (exit 1). Reports were saved to `/tmp/flaky/r<N>.json`.

## The failure
- Test: `tests/detective.test.ts` > "detective records per-test results for a stable file"
- Error: `AssertionError: expected -1701 to be greater than 0` (`tests/detective.test.ts:16`, `rec.durationMs`)

## Real cause
`runFileOnce` in `src/detective.ts` measured duration with `Date.now()` (wall clock). The system clock stepped backwards by about 1.7 s during the run (clock sync under WSL2), so `end - start` was negative. The test was right: a duration can never be negative. The bug was in the app code.

## Fix
Durations now use the monotonic `performance.now()`, which cannot go backwards. Log timestamps (`ts`) stay real wall-clock time and are never adjusted. Order in the log is shown by a separate `seq` counter. No retries or skips were added.
