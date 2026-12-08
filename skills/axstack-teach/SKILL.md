---
name: axstack-teach
description: When the user explicitly asks to be taught, tutored, quizzed, or drilled to mastery on a topic ("teach me", "tutor me", "quiz me", "drill me", "help me master"), use axstack-teach to run a Socratic tutoring loop with adversarial review and T3 inline visuals when possible.
---

# Teach

Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). Workers keep their assigned
scope and never dispatch.

On driver entry, sweep under [Workspace hygiene](../axstack/references/workspace-hygiene.md); dispatched workers do not sweep.
For every dispatch brief, name its private `<run dir>/evidence/<dispatch>/` folder.

Before acting, load [Standing contracts](../axstack/references/contracts.md),
then follow its required lifecycle and audit pointers. Ordinary work in the current chat needs no launch preflight;
load the [T3 runtime boundary](../axstack/references/t3-runtime.md) only
immediately before an actual profile dispatch.

## Default Socratic loop

Read and follow the vendored [SOCRATIC-TUTOR.md](SOCRATIC-TUTOR.md) verbatim as the default tutoring protocol:
diagnostic placement, a 0-5 skill map, one question at a time, spaced review, a final mixed assessment, and its user commands.

Never start a Socratic tutoring quiz for one-off explain questions ("explain X", "what is X", "how does X work"); route those to [Explain](../axstack-explain/SKILL.md).

## Axstack layers on top

1. **Independent adversarial review:** Require independent adversarial review via `axstack-explainer-review` for tutoring plans, skill maps, consequential claims, and visual artifacts before delivery, following [Explain](../axstack-explain/SKILL.md) and [Delivery](../axstack-explain/references/delivery.md). For codebase or PR topics, ground every question and claim in inspected source before quizzing.
2. **T3 inline visuals when possible:** Show skill maps, progress updates, and visual concept explanations in T3 inline visuals when possible, following [Inline pages](../axstack-explain/references/inline-pages.md), [design.md](../axstack-explain/references/design.md), [neon.md](../axstack-explain/references/neon.md), and [FRONTEND-DESIGN.md](../axstack-explain/references/frontend-design/FRONTEND-DESIGN.md). Keep single short questions in chat, and fall back to chat ASCII when inline visuals are unavailable.

Vendored reference: [socratic-tutor](PROVENANCE.md), MIT.
