---
name: axstack-explain
description: Use to explain or defend a system, decision or change, map its impact, diagram a flow or create a visual explanation from evidence.
---

# Explain

Apply [contracts](../axstack/references/contracts.md). Identify the audience,
question, format, theme and publication boundary. A one-off question needs
a direct answer. Use [Teach](../axstack-teach/SKILL.md) for tutoring.

## 1. Trace the answer

Inspect the relevant code, tests, docs and live output. Pin each source by
revision or content hash and record the time window. Trace inputs, state,
branches, dependencies and outputs. Mark material claims **implemented**,
**tested**, **live observed**, **planned** or **unknown** independently.
Scope absence claims to what was inspected.

- For blast radius, follow callers, consumers and persisted data beyond the
  diff. Identify the critical safety claim and run a discriminating check
  against real code or mark it unproven.
- For decisions, use commits, reviews, issues and design records. Distinguish
  documented reasons from inference. Cover the outcome and missing rationale.
- For whole-system questions use [whiteboard defense](references/whiteboard-defense.md).
  For system maps use [architecture diagrams](references/architecture-diagram.md).

## 2. Choose a form

Lead with the answer. Preserve rationale, trade-offs, uncertainty and evidence.
Limit the primary explanation to 700 words including labels, tables, hidden
sections and captions. Move supporting detail to an appendix without hiding
essential answers. [Publish](../axstack-publish/SKILL.md#2-prepare-the-final-artifact)
articles use a reading-time line instead. Honor explicit format requests.

- Use [Mermaid](references/mermaid.md) for diagrams unless another format is
  requested. For diagram-led chat, use checked fences. Use pre-rendered SVG
  in HTML. Apply [fidelity](references/fidelity.md) to all visuals.
- For an inline explanation use [inline pages](references/inline-pages.md).
  For HTML read [design](references/design.md), [Neon](references/neon.md)
  and [frontend-design](references/frontend-design/FRONTEND-DESIGN.md).
  Use the latter for composition within the hard rules and palette.
- Only explicit physical, isometric or anatomy requests use the
  [Anatomy kit](../axstack-anatomy/SKILL.md). Its craft and theme rules apply.
- The driver can write ordinary chat and inline visuals. Use one
  `axstack-author` for architecture, Anatomy and article adaptations.
  Give the author the question, source map, digest, format and constraints
  under [T3 dispatch](../axstack/references/t3-runtime.md).

## 3. Verify and deliver

Use [visual QA](references/visual-qa.md) and [delivery](references/delivery.md).
Require one independent cross-lab `axstack-reviewer` for every final visual,
complex or consequential claim, gap report, spec readback, safety claim and
whiteboard defense. Give the reviewer the exact bytes, all sources, limitations
and observations. For disposable prototypes use the
[prototype rules](references/inline-pages.md#prototype-pages).

Separate source, test, rendered and published proof. State missing checks.
Before public delivery remove private identifiers, paths, prompts, messages,
credentials and internal records, including embedded data and metadata.
External publication requires explicit authority.

Ideas: [archify](https://github.com/tt-a1i/archify), [diagram-design](https://github.com/cathrynlavery/diagram-design), [visual-explainer](https://github.com/nicobailon/visual-explainer), [Matt Pocock](https://github.com/mattpocock/skills), and [poteto](https://github.com/poteto/how); guidance uses Axstack's own words.

Vendored reference: [frontend-design](references/frontend-design/PROVENANCE.md), Apache-2.0.
