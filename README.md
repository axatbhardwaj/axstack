# Axstack

Four Markdown OODA skills for T3 Code plus lightweight helpers under `tools/`
that compile into one `axstack` command. [Copy the four skill folders
together](native/README.md) and start with the phase that fits your request.
The skills need no build step.

| Skill | Example request |
| --- | --- |
| [Observe](native/skills/axstack-observe/SKILL.md) | Compare the export ticket, open PRs and current code. What still breaks? |
| [Orient](native/skills/axstack-orient/SKILL.md) | Help me decide what a correct export looks like for a name with a comma. |
| [Decide](native/skills/axstack-decide/SKILL.md) | Compare fixes, try a round trip and map the ticket dependencies. |
| [Act](native/skills/axstack-act/SKILL.md) | Fix the exporter and verify that “Lee, Jo” comes back as one field. |

## The `axstack` command

With [Bun](https://bun.sh) 1.4 or later, build the binary and replace any
installed copy atomically:

```sh
scripts/build.sh ~/.local/bin/axstack.new
mv ~/.local/bin/axstack.new ~/.local/bin/axstack
```

| Command | Purpose | Source |
| --- | --- | --- |
| `axstack quota [--json]` | Read-only Claude, OpenAI and Google subscription quota | [quota.mjs](tools/quota.mjs) |
| `axstack context-sync [--apply]` | Sync the curated context repo to local agent instruction files | [sync.mjs](tools/context-sync/sync.mjs) |
| `axstack owner-sync <command>` | Check for meaningful changes and validate or publish pilot owner handoffs | [index.ts](tools/owner-sync/index.ts) |
| `axstack single-server` | Keep one live T3 server per host | [single-server.mjs](tools/single-server.mjs) |
| `axstack quiet-check` | Quiet facts for Review Manager | [quiet-check.mjs](tools/quiet-check.mjs) |
| `axstack voa <command>` | VOA snapshot, weekly cycle and ledger (`axstack voa help`) | [cli.ts](tools/cli.ts) |
| `axstack voa serve` | Read-only VOA dashboard and installable PWA | [server.ts](tools/voa/serve/server.ts) |

`quota`, `context-sync`, `single-server` and `quiet-check` also run directly with `node`.

Run `axstack voa serve` and open `http://127.0.0.1:8445` on the same host.
The dashboard combines VOA snapshots and owner handoffs with live quota and
workflow status. Use `axstack voa serve --help` for fixture paths or an
alternate port. The compiled binary contains the web assets.

Run `axstack owner-sync help` for the handoff commands. Pass the JSON from
`prepare` as `prepared` alongside per-owner `results` to `publish` on stdin.

To clear a hold, provide a related merged GitHub PR or completed issue URL.
Human clearance can cite an exact T3 message using
`t3-thread://v2/<environment>/<thread>#message=<message-id>` or `#run=<run-id>`.
The cited message must directly clear the named hold, for example
`I clear HOLD (release).`.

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
