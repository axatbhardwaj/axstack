# Writing Axstack skills

Write for the next decision the agent must make. Keep skills lean, direct, and self-contained.

## Authoring principles

- **One-line discovery trigger:** Use the user's words for when to select
  a user-invocable skill in frontmatter `description`, within 80 characters.
  For model-targeted skills (which set `user-invocable: false` to hide slash
  commands in Claude Code), open `description` with `"Apply when"` and keep the
  line at 80 characters or fewer. Keep explicit request boundaries and leave
  procedures to the skill body, so that models can pick and combine skills by
  intent.
- **Outcome first:** Open with the deliverable or state change. Order steps only when dependencies require ordering.
- **Local constraints:** Place each guard next to the action it governs rather than repeating disclaimers across paragraphs.
- **Single source of truth:** Keep shared rules in one file under `skills/axstack/references/` and point to it with when to read it.
- **Keep guidance short:** Cut boilerplate before adding text. Measure each
  principle skill with `context-budget.js principle` (maximum 500 `o200k_base`
  tokens including frontmatter). Judge skill behavior with blind outcome evals
  and user feedback rather than prose tests.
- **Original prose only:** Rewriting prose never authorizes changes to role policies, stop paths, timers, or merge authority.

## Validation

Test behavior, not phrasing:

- **Structural checks:** Verify valid frontmatter, resolvable relative links, and existing referenced role IDs and scripts (packaged skills stay self-contained).
- **Behavioral tests:** Cover CLI scripts and installer flows with `bun:test` fixtures under `tests/installer/` and `tests/workflows/`, using a private `0700` `TMPDIR` outside `$HOME`.
- **TDD boundary:** Behavior changes require a meaningful failing test before implementation. Editorial or structure-preserving rewrites run existing characterization checks green without manufacturing a red.
- **Live verification:** Static tests prove packaging and CLI behavior, not live provider auth or model compliance. Verify runtime changes against real T3 targets where scope allows.
