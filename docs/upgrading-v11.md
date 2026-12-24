# Upgrading to Axstack 11.0.0

Axstack 11.0.0 is a major release because its own reviews no longer leave
anything on a pull request. The merge gate now reads them from private
evidence that the driver supplies. There is nothing to set up.

| Caller | 10.0.0 | 11.0.0 and what to do |
|---|---|---|
| `axstack pr facts` on a PR created on or after 1 January 2027 | Hidden review comments pass | They hold. Supply `receipts` and `reviewRuns` in `--evidence`. |
| `axstack pr facts` on an older PR | Hidden review comments pass | They still pass. Every PR snapshot now needs `createdAt`. Collect it again with `forge-collect`. |
| Readers of `forge-collect` output | No `createdAt` | `prFile.createdAt` is added. |
| `axstack pr review --round N` | Input error | Prints `bindingLine` for both launch prompts. |
| `axstack pr review --requirements --receipt` | Prints the terms | A complete receipt also prints `receiptLine`. |

## Review a change

```mermaid
---
config:
  sequence:
    actorMargin: 50
    messageMargin: 42
---
sequenceDiagram
  accTitle: Private review of one change
  accDescr: The driver binds both reviewers to one revision and gives their receipts and T3 reads to the gate.
  participant D as Driver
  participant P as pr review
  participant R as Two reviewers
  participant G as pr facts
  D->>P: --round N
  P-->>D: bindingLine
  D->>R: both prompts with that line
  R-->>D: receipts and final replies
  D->>G: receipts and both T3 reads
  G-->>D: pass or hold
```

1. Take the round from your own T3 history. Count every attempted pair across
   restarts and replacement PRs.
2. Put `bindingLine` unchanged on its own line in both prompts. It names the
   round, base, head and digest.
3. Supply the latest pair. A new head or a moved base needs a new round.

The gate accepts a T3 read only as a whole. `pr facts --help` names the exact
read to save, with `runLimit` 50. If a later T3 release adds a field, the gate
ignores it and lists it under `unknownT3Fields`.

When an older PR moves to private evidence, its round must be higher than every
round in its old review comments.

## What the gate can no longer see

Nothing is stored, so the gate judges only the pair it is given. It cannot
detect:

1. **A later round that nobody supplied, including one that rejected the same
   revision.** This is the serious one. Never rerun reviewers on an unchanged
   revision to get a different verdict.
2. **A wrong round number.** The round limit applies to the number that both
   prompts and receipts name.
3. **A round that never finished.** It still counts, so the driver must count it.
4. **A reviewer on the coordinator's model.** `axstack dispatch --exclude` still
   prevents it at launch.

## When the old reader goes away

The code that reads hidden comments can be deleted once no open PR of your own
was created before 1 January 2027. Nothing writes those comments any more.
