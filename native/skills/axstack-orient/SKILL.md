---
name: axstack-orient
description: Grill me about an idea, challenge assumptions, clarify requirements or agree on scope before design. Use for a standalone interview.
---

# Orient

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start
with the idea, even if there is no research report. Identify who is affected,
what happens today and what would count as success. Link the user's own
words and amendments to the intended outcome. Give an example that could pass the
plan yet fail the user, so reviewers can test the direction itself.

Confirm the project's native tracker. Ask the user if it's unclear.
Before locking scope on long-running or resumed threads, recheck HEAD,
open PRs, tracker issues, active sibling threads and live configuration
or releases.

## Grill me

1. Check what already works. Resolve factual questions through Observe before
   asking the user. If records disagree, name the conflict and investigate.
   Never turn missing access into an assumed requirement. If the owner
   challenges a finding, check the evidence and explain what changed or
   why the original conclusion still holds.
2. For substantial work ask both other families independently what could
   invalidate the premise, which constraints conflict and what questions
   would change the scope. Test the requirements against a concrete example.
   Push back with evidence, including when leaving things alone is enough.
   Use [Council](../axstack-observe/SKILL.md#evidence-and-council) for consequential choices.
3. Map which choices depend on others. Ask the owner **one material question
   at a time** whose prerequisites are settled. Recommend an answer, explain
   the trade-off and wait. For example, “Should an explicit resend create a
   new invitation? I recommend yes so users can recover a lost email, even
   though the recipient may see two messages.”
4. Record the answer, prune branches it closes and revisit assumptions it
   changes. Stop when every material branch is settled or explicitly excluded.
   Keep unresolved dependencies visible and hold only the affected work.

When friction recurs, show the evidence, its impact and a proposed remedy.
Keep nonblocking improvements separate until the owner signs off.

Read back the problem, requirements, success and failure examples, exclusions
and open decisions. Obtain explicit signoff on that scope and link its source
and revision. Reuse matching approval. Separate new ideas for their own
signoff. An interview ends here. Proceed to Decide only with planning authority.
