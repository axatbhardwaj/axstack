---
name: axstack-teach
description: When the user explicitly asks to be taught, tutored, quizzed, or drilled to mastery on a topic ("teach me", "tutor me", "quiz me", "drill me", "help me master"), use axstack-teach to run a Socratic tutoring loop with adversarial review and T3 inline visuals when possible.
---

# Teach

Before acting, load [contracts](../axstack/references/contracts.md) and follow
their lifecycle and audit links. Use [parallel delivery](../axstack/references/parallel-first.md#ready-work).
Workers keep their assigned scope and never dispatch.
Name the private `<run dir>/evidence/<dispatch>/` folder in each dispatch brief.
Ordinary work in the current chat needs no launch preflight;
load the [T3 runtime boundary](../axstack/references/t3-runtime.md) only
immediately before an actual profile dispatch.

## Default Socratic loop

Follow the vendored [Socratic tutoring protocol](SOCRATIC-TUTOR.md) verbatim by default.

Never start a Socratic tutoring quiz for one-off explain questions ("explain X", "what is X", "how does X work"); route those to [Explain](../axstack-explain/SKILL.md).

## Axstack layers on top

1. **Independent adversarial review:** Require independent adversarial review via `axstack-explainer-review` for tutoring plans, skill maps, consequential claims, and visual artifacts before delivery, following [Explain](../axstack-explain/SKILL.md) and [Delivery](../axstack-explain/references/delivery.md). For codebase or PR topics, ground every question and claim in inspected source before quizzing.
2. **T3 inline visuals when possible:** Show skill maps, progress updates, and visual concept explanations in T3 inline visuals when possible, following [Inline pages](../axstack-explain/references/inline-pages.md), [design.md](../axstack-explain/references/design.md), [neon.md](../axstack-explain/references/neon.md), and [FRONTEND-DESIGN.md](../axstack-explain/references/frontend-design/FRONTEND-DESIGN.md). Keep single short questions in chat, and fall back to chat ASCII when inline visuals are unavailable.

Vendored reference: [socratic-tutor](PROVENANCE.md), MIT.
