---
name: axstack-council
description: Use for substantive planning, a requested comparison of independent designs or automatic review or repair recovery. Three blind proposals by default, optional anonymized judging with --judge.
---

# Council

Follow [contracts](../axstack/references/contracts.md) and
[T3 preflight](../axstack/references/t3-runtime.md#preflight-and-binding).
For recovery require a changed approach and red-to-green regression evidence
before fresh independent review, because advice needs validation.
Council never grants approval or resets rounds, because
[limits](../axstack-implement/SKILL.md#3-publish-and-review) still apply.

1. Freeze one brief with the question, current facts, evidence pointers,
   constraints, alternatives already ruled out, success criteria and return
   format. Ask each seat for an actionable proposal, trade-offs, strongest
   objection, likely failure and the cheapest discriminating check.
2. Run `axstack dispatch --council --capabilities "$CAPS" --json`.
   Use `--judge` only on request. Require three distinct lab seats at high
   effort. The picker supplies Fable or Opus, Neon and Astra. Hold a missing
   seat and report the gap, because an incomplete panel cannot support the
   promised comparison.
3. Pass each seat's `delegateArgs` to a separate read-only `delegate_task`
   in parallel. Give all three identical inputs and separate private outputs.
   Never disclose other proposals, seat assignments or interim results.
4. The owner synthesizes all three completed proposals.
   Check claims against primary evidence, compare on the same criteria and
   explain decisive disagreements. Select or combine concrete ideas. Report
   the recommendation, costs, unresolved risks and next check.

## Optional judging

With `--judge`, first collect the same three proposals. Strip names, models,
metadata and identifying links. Shuffle the mapping privately and label the
substance A, B and C without changing the technical claims. Use three fresh
blind children, one per returned lab, with the same anonymized packet and
`judgeRubric`. Never reveal the mapping or other ranks.

Require a forced rank **#1 / #2 / #3** without ties, dealbreakers with evidence
and the best idea to steal. No numerical scores. After all six calls, the
owner reconciles the rankings and evidence, reports dissent and explains the
choice. Treat votes as advice. A decision requiring user consent remains open.
