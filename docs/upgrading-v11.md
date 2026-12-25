# Upgrading to Axstack 11.0.0

Axstack 11.0.0 is a major release because the lane vote replaces the scope
vote. Saved scope votes and older reviewer receipts no longer pass. Older upgrade
guides describe their own release and are no longer all replayed on newer code.

| Caller | 10.x | 11.0.0 and what to do |
|---|---|---|
| `ticket-check MAP` | Reads `scopeAudit` with a spec, digests and costs | Reads `laneVotes: {ID: {summary, votes}}`. Collect new votes with the brief from `--help`. |
| `ticket-check MAP --audit-packet` | Prints the voting packet | Gone. Voters get only the summary and the brief. |
| `ticket-check` on a single ticket without `paths` | Passes and then fails in the PR check | Exit 1. Name the paths. |
| `axstack pr facts --evidence` | Reads `scopeAudit` | Reads `ticket` and `laneVote`. The `scope-audit` term is now `lane`. |
| `axstack pr facts --ready` | Needs exactly two receipts | One is enough on fast and normal work. Sensitive work needs two or `--waiver` with a link to Axat's message. |
| `axstack pr review --receipt` with `--requirements` | No lane | The receipt needs `lane`. |

A vote no longer binds to the ticket text, so small ticket edits keep it. When
only the base moves and the change is identical, the vote, proof and reviews
still count once CI passes on the new base. Record `base` in `logicalScope` so
that its verdict survives the move.
