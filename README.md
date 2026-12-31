# Axstack

Six Markdown skills for T3 Code. [Copy the six folders together](native/README.md)
and start with the one that fits your request. No build or installer is needed.

| Skill | Example request |
| --- | --- |
| [Observe](native/skills/axstack-observe/SKILL.md) | Compare the export ticket, open PRs and current code. What still breaks? |
| [Orient](native/skills/axstack-orient/SKILL.md) | Help me decide what a correct export looks like for a name with a comma. |
| [Decide](native/skills/axstack-decide/SKILL.md) | Compare fixes, try a round trip and map the ticket dependencies. |
| [Act](native/skills/axstack-act/SKILL.md) | Fix the exporter and verify that “Lee, Jo” comes back as one field. |
| [Explain](native/skills/axstack-explain/SKILL.md) | Draw a diagram in chat showing how the parser handles quoted commas. |
| [Publish](native/skills/axstack-publish/SKILL.md) | Publish the export guide privately at `https://example.org/export`. |

See [contributor instructions](AGENTS.md) for review and local checks.
See the [optional Blood CLI](cli/README.md) for model routing and read-only move planning.

## Earlier installations

This repository no longer ships the v12 package. Existing installations and
their automation are managed separately. For recovery, use the
[pre-retirement source](https://github.com/axatbhardwaj/axstack/tree/0744bdf53bfebc60222e989e8e3955b194176a4d),
[workflow health guide](https://github.com/axatbhardwaj/axstack/blob/0744bdf53bfebc60222e989e8e3955b194176a4d/docs/workflow-health.md)
or [retired desktop archive](https://github.com/axatbhardwaj/axstack/tree/0744bdf53bfebc60222e989e8e3955b194176a4d/voa-now).
The published [v12.0.0 source](https://github.com/axatbhardwaj/axstack/tree/v12.0.0)
remains available separately.

## Credits

Axstack uses the [MIT license](LICENSE). Orient draws on Matt Pocock's
[Grill Me and Grilling](https://github.com/mattpocock/skills/tree/349eb107553f051004ac8fb48323ba4e0e804193/skills/productivity)
under [MIT](notices/grill-me/LICENSE).

The archive above records the sources for these retired components.
Their notices remain available for [Anatomy](notices/anatomy/LICENSE),
[frontend-design](notices/frontend-design/LICENSE.txt),
[Socratic Tutor](notices/socratic-tutor/LICENSE.md),
[Mermaid](notices/mermaid/LICENSE) and its [dependencies](notices/mermaid/THIRD-PARTY-NOTICES),
[ELK](notices/mermaid/ELK-LICENSE), [Pele](notices/pele/LICENSE)
and the [T3 desktop patch](notices/voa-now/LICENSE).
