---
name: axstack-teach
description: Use for explicit tutoring, quiz or mastery requests with Socratic questions, adversarial review and T3 inline visuals when possible.
---

# Teach

Before acting, load [contracts](../axstack/references/contracts.md) and follow
their lifecycle and audit links. Use [parallel delivery](../axstack/references/parallel-first.md#ready-work)
and [worker limits](../axstack/references/t3-runtime.md#brief-and-return).
Name the private `<run dir>/evidence/<dispatch>/` folder in each dispatch brief.
Load [T3 runtime](../axstack/references/t3-runtime.md) only immediately before
actual profile dispatch.

## Default Socratic loop

Follow the vendored [Socratic tutoring protocol](SOCRATIC-TUTOR.md) verbatim by default.

Route [one-off questions](SOCRATIC-TUTOR.md#guard-confirm-intent-before-starting)
to [Explain](../axstack-explain/SKILL.md).

## Axstack layers on top

1. **Independent adversarial review:** Require independent adversarial review via `axstack-explainer-review` for tutoring plans, skill maps, consequential claims, and visual artifacts before delivery, following [Explain](../axstack-explain/SKILL.md) and [Delivery](../axstack-explain/references/delivery.md). For codebase or PR topics, ground every question and claim in inspected source before quizzing.
2. **T3 inline visuals when possible:** Show skill maps, progress updates, and visual concept explanations in T3 inline visuals when possible, following [Inline pages](../axstack-explain/references/inline-pages.md), [design.md](../axstack-explain/references/design.md), [neon.md](../axstack-explain/references/neon.md), and [FRONTEND-DESIGN.md](../axstack-explain/references/frontend-design/FRONTEND-DESIGN.md). Keep single short questions in chat, and fall back to chat ASCII when inline visuals are unavailable.

Vendored reference: [socratic-tutor](PROVENANCE.md), MIT.
