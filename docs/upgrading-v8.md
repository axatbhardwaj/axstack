# Upgrading to Axstack 8.0.0

Axstack 8.0.0 is a major release because valid v7 PR snapshots and ticket maps
can now hold. Before upgrading automation, update the callers below and
replay one known-good PR and ticket on the new version.

| Caller | v7 input | v8 result and migration |
|---|---|---|
| `axstack pr facts` | Passing snapshot without CI checkout or ticket audit evidence | Exit 2. Collect current CI evidence and attach the approved ticket audit. |
| `ticket-check MAP` and `--changed` | Valid map without a scope audit | Exit 1. Audit each ticket and regenerate the ticket map diagram. |
| `ticket-check --spec` | Spec with only an ELK overview | Exit 1. Supply the C4 container, state and sequence views. |
| `forge-collect collect --input` | Saved CheckRun without `startedAt` | Exit 2. Recollect the GraphQL reads with check run ordering fields. |
| `wait-record build` | Typed wait with a bare dependency ID such as `task-1` | Exit 2. Use the actual native dependency ID. |

## PR facts and CI

Run the same facts command before and after the migration. Set `BASE` to
the current target tip and `HEAD` to the PR head. Use the effect you verified
for the candidate. This example is for a below-staging change.

```sh case=pr-facts
axstack pr facts --repo . --base "$BASE" --head "$HEAD" --pr-file pr.json --evidence evidence.json --effect below-staging --json
```

An otherwise passing v7 snapshot now exits 2 with `ci-fresh` and
`scope-audit` unknown. Keep the existing review, entrypoint, isolation and
logical scope evidence. Refresh these two inputs:

1. **`pr.json`**. Run the collector from the Axstack package or checkout
   with the real repository and PR number. Save the result's `prFile`
   object as `pr.json` and include the actual `authorLabs`. Live collection
   requires a working authenticated GitHub CLI with access to the CI logs.

   ```sh
   bun skills/axstack/scripts/forge-collect.js collect --repo OWNER/REPO --pr NUMBER --ci-runs --json
   ```

   Check for a verified `url`, `baseTipOid`, `ciRunsTruncated: false`, and
   a `ciRuns` list with `workflow`, `event`, `id`, `attempt`, `headSha`
   and `testedBaseSha`. Freshness uses the highest run ID per workflow
   for a `pull_request` event at this head. `testedBaseSha` comes from
   the run's checkout log. A passing `checks` term can coexist with a
   failed `ci-fresh` term. If the run tested an old base, verify the PR
   merge ref has the current base as its first parent, then close and
   reopen the PR to trigger a fresh event. If the merge ref stays stale,
   retarget the base away and back and verify the parent again. Re-running
   the original event keeps its run ID and old merge commit.
2. **`evidence.json`**. Add `scopeAudit: {url, digest, ticket, spec,
   approvalRef, votes}`. Use the verified PR URL and the current
   `axstack pr review` packet digest. Copy the full admitted ticket and its
   three votes as an array, with the exact spec text and approval reference
   from the private map. Verify the T3 runs and check that ticket paths
   cover the packet, including both sides of renames.

Rerun the facts command. Both terms should pass before using the result
as evidence for a merge decision. A diff-only invocation with neither
`--pr-file` nor `--evidence` still reports both terms as `n/a`.

### Saved forge reads

```sh case=forge-collect
bun skills/axstack/scripts/forge-collect.js collect --input forge.json --json
```

Recollect old CheckRun rows with `startedAt`, `databaseId`, app slug and
workflow ID. If app, workflow and job name match, the newest start time
wins. A larger `databaseId` breaks an equal-time tie. Missing or invalid
`startedAt` makes `checks` unknown and sets `prFile.checks` to `null`.
Offline collection accepts saved Actions evidence under
`actions: {runs, jobs, logs}` and omits the verified PR URL.
Use verified live identity as the source for that URL.

## Ticket maps and specs

1. Add `source` to each ticket (`spec`, `finding` or `idea`). Add the
   exact approved spec and verified approval reference as
   `scopeAudit.spec` and `scopeAudit.approvalRef` in the private map.
2. Run `bun skills/axstack/scripts/ticket-check.js map.json --audit-packet`.
   Use the frozen output for three blind medium-effort votes from native
   Antigravity Helium, Claude Sonnet 5.5 and Codex Sol 6.2. Verify the
   completed runs and save the votes under `scopeAudit.votes[ticketId]`.
   Each vote binds the ticket and exact spec by digest. A vote can cite
   approval for planned work only when it quotes a matching spec line.
   Any valid `ask-axat` vote escalates to Council. Recollect votes if the
   ticket or approved text changes.
3. Generate `designDiagram` with
   `bun skills/axstack/scripts/ticket-check.js map.json --mermaid` and save
   its output in the map. Rerun admission and any changed-path checks.
   The packet and diagram commands prepare artifacts. Admission requires
   a proceed verdict for every ticket.

```sh case=ticket-map
bun skills/axstack/scripts/ticket-check.js map.json
```

The existing `--spec` check now requires exactly three rendered Mermaid
views. Give each view its own Markdown section with explanatory prose.
Put the C4 container view first. Use an ELK `flowchart TB` with a named
system boundary, nodes labeled with name and role or technology, and
labeled relationships. Add a `stateDiagram-v2` with a transition and a
`sequenceDiagram` with labeled `alt` and `else` paths containing messages.
Use accessible titles and descriptions.

```sh case=spec
bun skills/axstack/scripts/ticket-check.js --spec spec.md
```

## Wait records and parent relay

Build new Wait v2 records from typed facts. Set `dependency.pr` to
`{repo, number}` for a GitHub PR or `null` for no PR. When that field is
present, supply a canonical PR URL, `none`, or the native launch,
workflow-task or delegated-task ID. For example, replace a bare alias
`task-1` with the observed `node:delegated-task:task-1` if that is its actual
ID. Keep legacy records without `dependency.pr` as historical reads.
Regenerate active waits from current facts before using the relay.

```sh case=wait-record
bun skills/axstack/scripts/wait-record.js build --input wait.json --json
```

Run `bun skills/axstack/scripts/handoff-check.js check --input FILE --decisions PATH`
before stopping on a hold. Select the PR in `hold.record.dependency.pr`.
With v8 a successful record check can write the matching `*.handoff.json`
beside the decisions log. Relay reads that snapshot and the current Wait
digest. Check the owner workflow's
`wake-slot-<n>` with `t3 workflow show <run-id> --json` when it wakes the
parent. The relay uses one pass and tracks acknowledged deliveries in
T3's store. Its wake payload is evidence for the owner.

## T3 workflow versions

If you opted in, update the corresponding bindings and registry health
checks. Reinstalling Axstack stages the bundles. Opt in separately with a
fresh conformance receipt and verify the registered identity and trigger
in T3. See [workflow activation](workflow-activation.md).

| Workflow | v7 package | v8 package |
|---|---:|---:|
| `axstack-dependabot-merge` | 8 | 10 |
| `axstack-fleet-cleanup` | 8 | 10 |
| `axstack-pr-triage` | 1 | 2 |
| `axstack-release-reinstall` | 9 | 11 |
| `axstack-watch-backstops` | 1 | 2 |

New runs use the newest registered version. Existing runs keep their
version. End watch-backstops v1 before starting v2 for the same owner.
Add `skillsDirectory` and `stateDir` to the v2 binding and start with
`shadow: true` to verify proposed wakes without sending them. For fleet
cleanup, disable the predecessor schedule and verify it is disabled
before activating the new one. To roll back, drain the newer runs and
remove that version while its predecessor is still registered.

## Model bindings

- **Discovery and budget races.** Refresh the native Antigravity catalog
  and bind `gemini-helium` with `thought_level: medium`. Update templates
  that expect Hydrogen in new discovery or budget proposals. Historical
  Council and race evidence can still name Hydrogen, and explicit scoped
  Hydrogen pins require the exact catalog entry. Helium spend counts
  under Google.
- **Read-only classification.** PR triage v2 prefers Helium medium and can
  use Neon medium with fresh measured Google quota. Use the
  [activation guide](workflow-activation.md#nightly-pr-triage) to set up quota
  freshness and inspect incomplete runs.
- **Opus coordination.** Refresh owner and driver targets from
  `axstack dispatch`. Routine Opus targets now use `effort: medium`.
  Pass `--security` to dispatch or quota pick for security coordination
  at high effort. The scheduled Dependabot owner still uses high when
  Opus is selected.
- **Council judging.** Before launching judges, freeze the anonymous
  packet and run `bun skills/axstack/scripts/council-evidence.js preflight INPUT.json`
  with its digest and three distinct completed T3 proposal run IDs.
  Verify the runs in T3 and validate the final evidence after judging.
