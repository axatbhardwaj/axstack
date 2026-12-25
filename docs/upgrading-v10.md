# Upgrading to Axstack 10.0.0

Axstack 10.0.0 is a major release because ticket maps that were valid in 9.4.0
now fail until every requirement names its proof. From 7.x or older, read the
[v8 upgrade guide](upgrading-v8.md) first, but take the voting models from
`ticket-check --help`, because they have changed since.

| Caller | 9.4.0 | 10.0.0 and what to do |
|---|---|---|
| `ticket-check MAP`, `--audit-packet` and `--changed` | A map without `proof` passes | Exit 1. Add proof to every ticket, then collect fresh scope votes. |
| `dispatch --race --evidence` | A race plan saved by 9.4.0 passes | Exit 2, because every saved plan holds `absoluteLimit`. Plan the race again. |
| `dispatch --round` | A number too large to hold exactly is held with exit 2 | Exit 1, on purpose, because such a number cannot be compared. Pass the real round number. |
| Readers of the review budget in JSON output | `absoluteLimit` is a number, and `maxRounds` is 4 or 5 after Council | `absoluteLimit` is gone from every result. `maxRounds` is null after Council, because rounds have no final limit. |
| Readers of `circuitBreaker` | `recovery-exhausted` above 4 or 5 rounds | That value is gone. Only `escalate-to-council` remains, above the first cap without `--after-council`. |
| `axstack pr facts` without `--ready` | Passes | Same exit code unless proof evidence is given. The JSON adds `ready` and the terms `proof` and `receipts`. The skills now require `--ready` before Ready and merge. |

## Ticket maps

Give each ticket one `proof` entry per item in `requirementIds`. This example
is for one requirement called `greeting`:

```json
{
  "proof": [
    {
      "requirement": "greeting",
      "name": "The new greeting is shown",
      "kinds": ["bug-fix"],
      "expected": "The same steps show the old greeting before and the new one after"
    }
  ]
}
```

1. Choose the kinds from the table in the [Plan skill](../skills/axstack-plan/SKILL.md).
2. Send the output of `ticket-check MAP --audit-packet` to the three voting
   models that `ticket-check --help` lists and store their new votes, because a
   vote covers the exact ticket and adding proof changes it.
3. Run `ticket-check MAP` again. The diagram does not change.

In a source checkout, `tests/workflows/upgrading-v10.test.js` runs this
example. Set `UPGRADE_V10_BEFORE_ROOT` to an extracted 9.4.0 package to replay
the old map.

## Open PRs

A PR can stay a draft without proof. Before Ready, add its proof table and
evidence as the [Implement reference](../skills/axstack-implement/references/pr.md#proof)
describes.
