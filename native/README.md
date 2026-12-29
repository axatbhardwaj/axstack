# Try the native Axstack CLI

This experimental Linux x86-64 build installs a program and four OODA skills in a
private directory. The trusted external release verifies the selected copy on
each read. Installer commands run offline and leave the
existing Axstack installation, project instructions, hooks and services alone.

## Build a local release

Use Anomaly Blood 0.0.26 with its matching offline standard store, Clang and
GNU ld. Run from a reviewed copy of `native/` with a private writable parent.
Use a local filesystem with procfs available and keep other writers out.

```sh
umask 077
export BLOOD_CPU=generic BLOOD_JOBS=2
blood check --db ../db --offline
blood lint --db ../db --dead
blood test --db ../db --offline --engine native
mkdir -m 700 ../release ../prefix
blood build --db ../db --offline --opt 0 -o ../release/axstack
chmod 700 ../release/axstack
for phase in skills/axstack-*; do
    mkdir -m 700 "../release/${phase##*/}"
    install -m 600 "$phase/SKILL.md" "../release/${phase##*/}/SKILL.md"
done
cli="$(realpath ../release)/axstack"
prefix="$(realpath ../prefix)"
"$cli" --prefix "$prefix" install
"$cli" --prefix "$prefix" verify
"$cli" --prefix "$prefix" skill read axstack-observe
```

The prefix must already exist, be owned by the caller at mode 0700 and be
separate from the release. Use absolute paths without symlinks or dot segments.
The public phases are `axstack-observe`, `axstack-orient`, `axstack-decide`
and `axstack-act`. An edit to any installed file blocks all reads.

## Update and recover

Run the new independently trusted release with `--prefix "$prefix" update`.
An update checks the old copy against its recorded content digest. Use
`recover` with the intended trusted release to repair a damaged copy or roll
back. Repeat `install` after an interrupted first install. Each publication
syncs a fresh copy before switching `current` atomically. Old and partial
directories stay intact. Identical healthy selections are reused.

The digest detects drift. Verify the release separately before invoking it,
because the program and skills beside it are the trust source. Signing,
automatic cleanup and power-loss testing remain open. A malformed selector,
missing selected directory or unsafe permissions require manual inspection.

A busy lock returns 75. Other refusals return 1. After an uncertain final
sync inspect `current` and run `verify` again before deciding whether to retry.
See [developer checks](dev/README.md) for the disposable Git and recovery suite.

## Verify one Orca worker receipt

From an Orca session with trusted paired environments and the matching absolute
`ORCA_CLI_COMMAND`, run `"$cli" receipt < request.json`. This command queries
the coordinator and execution host. Run it as the coordinator. Orca 1.4.326
can stamp a first brief fetch for a worker or unbound caller. The verifier
only requests briefs for completed dispatches and never uses that timestamp
as evidence of delivery. It starts no jobs and changes no files or verdicts.

Provide a private JSON object with
the following string fields. Keep the expected inputs independently of the
worker, because a worker can claim any model or outcome.

| Fields | Source |
| --- | --- |
| `coordinator`, `host` | Use `local` for the coordinator and a local worker. For a remote worker use the coordinator’s exact paired environment ID frozen at launch |
| `run`, `task`, `dispatch` | Coordinator's launch receipt |
| `agent`, `model`, `effort` | Expected launch settings |
| `spec_sha256`, `body_sha256` | Lowercase SHA-256 of the frozen Task spec and the report body being checked, exact UTF-8 bytes |

Exit 0 means the supplied hashes match live records. The verifier checks the
requested, configured and admitted model and effort. Missing runtime settings
hold the receipt even when launch settings agree. It compares the full Task
section and dispatched prompt with the first and only user input, then matches
the Task report to one sender-bound completion in the coordinator inbox. It joins
hosts by Task and Dispatch because each host can have its own Run ID.

A worker requesting changes can have a valid receipt. Check the verdict, scope,
freshness and reviewer independence separately. The command cannot establish
attention, authority or protection from a compromised account or runtime.
Use a fresh chat per dispatch. This checks only the visible turn and coordinator
mail. It cannot certify earlier history, later model switches or helper work.
The remote host must match the coordinator's recorded server ID and be reachable.
Use simple environment IDs. Spaced names and relayed WSL selectors are unsupported.

The command refuses terminal runs, missing or shortened messages, ambiguous
truncation, and chats or mailboxes at the 100-entry limit. Tool calls count
toward that limit. Every limited chat holds, even if the visible prompt matches.
Orca 1.4.326 uses the same flag for shortened tools and omitted history.
Reserve the line `=== TASK ===` for Orca's own prompt delimiter.
Keep receipts private.

## Verify a pair of reviews

Before dispatch, freeze one Task spec for both reviewers. Start it with the
following line, substituting the actual values. Put the brief on the next line.

```text
REVIEW WRITER BASE HEAD DIFF NONCE AGENT1/MODEL1 AGENT2/MODEL2
```

Use the sole writing agent as `WRITER`. This pilot recognizes `codex/gpt-6.3-astra`,
`claude/claude-opus-5-6` and `antigravity/gemini-4-neon`. Reserve both other
families at high effort in fresh chats on the same coordinator Run.

Keep the full Git commit IDs, SHA-256 of `git diff --binary BASE...HEAD`,
a fresh random 16-byte nonce and SHA-256 of the entire spec independently.
Use lowercase hex. Each report must start with `APPROVE BASE HEAD DIFF NONCE`
or `REQUEST_CHANGES BASE HEAD DIFF NONCE`, then evidence on the next line.
Keep verdict labels off subsequent lines. Read both reports before supplying
their body hashes. A third Task mentioning the same nonce in this Run
holds the round, because selecting two reports could hide a rejection.

```sh
"$cli" review "$writer" "$base" "$head" "$diff" "$nonce" "$spec_sha256" <pair.json
```

Supply the two receipt requests under `first` and `second` in spec order.
Exit 0 matches both approvals. Exit 2 matches a request for changes with
both records complete. Exit 1 holds the review as unknown. The caller must
recheck the current revision, writer history and round before relying on
the result. Replaying all old inputs can reproduce an old result. This check
neither interprets findings nor authorizes delivery.
