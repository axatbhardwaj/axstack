# Axstack

Four Markdown OODA skills for T3 Code plus lightweight standalone Node helpers
under `tools/`. [Copy the four skill folders together](native/README.md) and
start with the phase that fits your request. No build step is needed.

| Skill | Example request |
| --- | --- |
| [Observe](native/skills/axstack-observe/SKILL.md) | Compare the export ticket, open PRs and current code. What still breaks? |
| [Orient](native/skills/axstack-orient/SKILL.md) | Help me decide what a correct export looks like for a name with a comma. |
| [Decide](native/skills/axstack-decide/SKILL.md) | Compare fixes, try a round trip and map the ticket dependencies. |
| [Act](native/skills/axstack-act/SKILL.md) | Fix the exporter and verify that “Lee, Jo” comes back as one field. |

## Standalone helpers (`tools/`)

Plain Node scripts (system `node`, zero build step):

- [`tools/quota.mjs`](tools/quota.mjs) — Read-only Claude, OpenAI and Google subscription quota status (`node tools/quota.mjs [--json]`).
- [`tools/context-sync/sync.mjs`](tools/context-sync/sync.mjs) — Syncs the bound curated context repo to local agent instruction files.
- [`tools/single-server.mjs`](tools/single-server.mjs) — Ensures one live T3 server per host.
- [`tools/quiet-check.mjs`](tools/quiet-check.mjs) — Quiet check helper for Review Manager.
- [`tools/voa/axstack-voa`](tools/voa/axstack-voa) — VOA ledger, snapshot refresh and weekly cycle helper.

See [contributor instructions](AGENTS.md) for review and local checks.

## Earlier installations

The retired v12 package archive remains available at
[pre-retirement source](https://github.com/axatbhardwaj/axstack/tree/0744bdf53bfebc60222e989e8e3955b194176a4d)
and [v12.0.0](https://github.com/axatbhardwaj/axstack/tree/v12.0.0).

## Credits

Axstack uses the [MIT license](LICENSE). Orient draws on Matt Pocock's
[Grill Me and Grilling](https://github.com/mattpocock/skills/tree/349eb107553f051004ac8fb48323ba4e0e804193/skills/productivity)
under [MIT](notices/grill-me/LICENSE).

Their notices remain available for [Anatomy](notices/anatomy/LICENSE),
[frontend-design](notices/frontend-design/LICENSE.txt),
[Socratic Tutor](notices/socratic-tutor/LICENSE.md),
[Mermaid](notices/mermaid/LICENSE) and its [dependencies](notices/mermaid/THIRD-PARTY-NOTICES),
[ELK](notices/mermaid/ELK-LICENSE), [Pele](notices/pele/LICENSE)
and the [T3 desktop patch](notices/voa-now/LICENSE).
