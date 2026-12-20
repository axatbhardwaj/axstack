# Writing Axstack skills

Write for the next decision the agent must make. Keep skills lean, direct, and self-contained.

## Authoring principles

- **One-line discovery trigger:** Use the user's words for when to select
  the skill in frontmatter `description`, within 80 characters. Keep
  explicit request boundaries and leave procedures to the skill body,
  so that models can pick and combine skills by intent.
- **Outcome first:** Open with the deliverable or state change. Order steps only when dependencies require ordering.
- **Local constraints:** Place each guard next to the action it governs rather than repeating disclaimers across paragraphs.
- **Single source of truth:** Keep shared rules in one file under `skills/axstack/references/` and point to it with when to read it.
- **Prose targets** are set in `tests/workflows/prose-budget.json`. CI reports guidance size and warns when it exceeds a target. Cut boilerplate before adding text.
- **Original prose only:** Rewriting prose never authorizes changes to role policies, stop paths, timers, or merge authority.

## Validation

Test behavior, not phrasing:

- **Structural checks:** Verify valid frontmatter, resolvable relative links, and existing referenced role IDs and scripts (packaged skills stay self-contained).
- **Behavioral tests:** Cover CLI scripts and installer flows with `bun:test` fixtures under `tests/installer/` and `tests/workflows/`, using a private `0700` `TMPDIR` outside `$HOME`.
- **TDD boundary:** Behavior changes require a meaningful failing test before implementation. Editorial or structure-preserving rewrites run existing characterization checks green without manufacturing a red.
- **Live verification:** Static tests prove packaging and CLI behavior, not live provider auth or model compliance. Verify runtime changes against real T3 targets where scope allows.
