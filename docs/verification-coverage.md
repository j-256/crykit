# Verification coverage

## Test suite size assessment (2026-12-30)

**Keep the coverage matrix.** At [commit `598ce33a5a4c`](https://github.com/j-256/crykit/commit/598ce33a5a4c780d66eea79c2dd152545d1fba3f), CryKit had more lines of test code than application code. A single edit can require separate checks for validation, saving, offline reload, and recovery. The review found no whole test safe to remove among the candidates examined. Experiments sharing setup saved about 50 lines and showed no meaningful browser speedup.

The same expected result can protect different behavior. Two [scenario tests](../src/domain/validation.test.ts) expect valid stock. One caught a change that counted unused library builds against inventory. The other caught a change that charged twice for a single item held in both hands.

A focused pilot introduced 45 faults in inventory, equipment, and party validation, one at a time. Selected Vitest cases ran against all 45 and browser journeys against 11. Together they detected 43 faults. For 18 faults, just one test run failed. The two misses led to [regression tests](../src/domain/core.test.ts) for zero minimum quantities and reservations above exact stock. These results apply only to the sampled tests and faults.

## Why some tests are expensive

- **Browser recovery.** Storage and offline behavior can differ by engine. Chromium checks backup and device removal after queued edits sync. Firefox and WebKit run the same checks on a restored workspace to avoid preparing another account. See [account acceptance](accounts-acceptance.md#execution-and-remaining-gates).
- **Persistence.** Compact fixtures with real encryption and transactions can exercise rollback across failure points. Keep [multi-page transfer tests](../src/persistence/workspace-graph.test.ts) for faults that only appear when data crosses page boundaries.
- **Saved data and backups.** A recovery draft can differ from the last successful save. Inspect [stored records](../e2e/guest-planner-reader.ts) to verify persistence and the [downloaded archive](../e2e/planner-backup.ts) to verify what a player can recover.

## When to consolidate

Start with a measured runtime cost or recurring maintenance problem. Share setup first. Before removing a case, name the input, action, and outcome it protects, identify the retained test, and state which combinations would disappear. Check that the retained test catches a plausible regression under the same conditions. Measure runtime separately from lines removed.
