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
`ORCA_CLI_COMMAND`, run `"$cli" receipt < request.json`. This read-only command
queries the coordinator and execution host. Provide a private JSON object with
the following string fields. Keep the expected inputs independently of the
worker, because a worker can claim any model or outcome.

| Fields | Source |
| --- | --- |
| `coordinator`, `host` | Orca environment selectors, or `local` for this machine |
| `run`, `task`, `dispatch` | Coordinator's launch receipt |
| `agent`, `model`, `effort` | Expected launch settings |
| `spec_sha256`, `body_sha256` | Lowercase SHA-256 of the frozen Task spec and the report body being checked, exact UTF-8 bytes |

Exit 0 means the supplied hashes match live records. The verifier checks the
actual launch settings, full dispatched prompt against the worker's single chat
input, and Task result against one sender-bound completion message. It joins
hosts by Task and Dispatch because each host can have its own Run ID.

A worker requesting changes can have a valid receipt. Check the verdict, scope,
freshness and reviewer independence separately. The command cannot establish
attention, authority or protection from a compromised account or runtime.
It refuses terminal-only runs, incomplete chats, mailboxes at the 100-message
limit and unavailable or inconsistent evidence. Keep the result private.
