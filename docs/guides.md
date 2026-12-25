# Guides

Start these journeys in your T3 thread using `$skill` in Codex or `/skill` in Claude. [Concepts](concepts.md) explains the model; [Workflows](workflows.md) owns policy.

## Plan and build a feature

1. Run `$axstack-plan Scope account recovery with clear acceptance criteria and task slices.` to settle requirements, trade-offs, and executable slices.
2. For high-stakes or ambiguous architecture choices, invoke `$axstack-council` (3 blind lab proposals, always ranked by 3 anonymous `high` judges before the owner decides).
3. Run `$axstack-implement Build the approved slices.` The driver delegates each writer to an isolated worktree (`axstack-author`), runs one cross-lab `axstack-reviewer` at the exact SHA, checks `axstack pr facts`, and merges eligible own PRs once CI is green.

### Check a draft ticket map

Read the accepted requirements and the relevant project glossary entries at
the approved revision. Use concrete examples to settle ambiguous terms during
alignment. Keep accepted definitions in the project glossary and decisions
that outlive the ticket in an ADR.

The example audit records are fictional. For real maps, pin the approved spec and approval reference and collect three blind votes before handoff, because legacy diagrams alone cannot admit work.

Save this example as `tickets.json` and run the local checker from a source
checkout. With installed skills, use `axstack/scripts/ticket-check.js` under
your skills directory. The checker generates the design diagram; store it in
`designDiagram` and check the draft again.

```sh
bun skills/axstack/scripts/ticket-check.js tickets.json --audit-packet > packet.json
bun skills/axstack/scripts/ticket-check.js tickets.json --mermaid > diagram.mmd
bun -e 'const d = await Bun.file("tickets.json").json(); d.designDiagram = await Bun.file("diagram.mmd").text(); await Bun.write("tickets.json", JSON.stringify(d, null, 2));'
bun skills/axstack/scripts/ticket-check.js tickets.json
```

```json
{
  "acceptedRevision": "spec-v1",
  "requirements": ["aliases-resolve"],
  "glossary": [
    {"term": "Target", "definition": "A path a harness reads"},
    {"term": "Destination", "definition": "The underlying file to update"}
  ],
  "proposedTerms": [],
  "scopeAudit": {
    "spec": "List the configured alias paths and trace their shared file.",
    "approvalRef": "records/approval.md",
    "votes": {
      "alias-paths": [
        {"id":"alias-paths","revision":"spec-v1","ticketDigest":"05b2619b4a845d889558b222ca87e28e643bc71c072a08cf45d9648ab06e7423","specDigest":"9bcd85a13f3b2e901ed1cb0f019c3b7711d1264e0c496ab549756c86f1b85941","provider":"antigravity","model":"gemini-helium","options":{"thought_level":"medium"},"run":"run-antigravity","status":"completed","specLine":"List the configured alias paths and trace their shared file.","need":{"kind":"approval","ref":"records/approval.md"},"cost":{"prs":1,"lines":20,"reviewRounds":1},"verdict":"proceed"},
        {"id":"alias-paths","revision":"spec-v1","ticketDigest":"05b2619b4a845d889558b222ca87e28e643bc71c072a08cf45d9648ab06e7423","specDigest":"9bcd85a13f3b2e901ed1cb0f019c3b7711d1264e0c496ab549756c86f1b85941","provider":"claudeAgent","model":"claude-sonnet-5-6","options":{"effort":"medium"},"run":"run-claudeAgent","status":"completed","specLine":"List the configured alias paths and trace their shared file.","need":{"kind":"approval","ref":"records/approval.md"},"cost":{"prs":1,"lines":20,"reviewRounds":1},"verdict":"proceed"},
        {"id":"alias-paths","revision":"spec-v1","ticketDigest":"05b2619b4a845d889558b222ca87e28e643bc71c072a08cf45d9648ab06e7423","specDigest":"9bcd85a13f3b2e901ed1cb0f019c3b7711d1264e0c496ab549756c86f1b85941","provider":"codex","model":"gpt-6.2-sol","options":{"reasoningEffort":"medium"},"run":"run-codex","status":"completed","specLine":"List the configured alias paths and trace their shared file.","need":{"kind":"approval","ref":"records/approval.md"},"cost":{"prs":1,"lines":20,"reviewRounds":1},"verdict":"proceed"}
      ],
      "shared-file": [
        {"id":"shared-file","revision":"spec-v1","ticketDigest":"856fee7986eaa3c6d883367d045fd418ec6289edccf8b015a91c1e1636d24792","specDigest":"9bcd85a13f3b2e901ed1cb0f019c3b7711d1264e0c496ab549756c86f1b85941","provider":"antigravity","model":"gemini-helium","options":{"thought_level":"medium"},"run":"run-antigravity","status":"completed","specLine":"List the configured alias paths and trace their shared file.","need":{"kind":"approval","ref":"records/approval.md"},"cost":{"prs":1,"lines":20,"reviewRounds":1},"verdict":"proceed"},
        {"id":"shared-file","revision":"spec-v1","ticketDigest":"856fee7986eaa3c6d883367d045fd418ec6289edccf8b015a91c1e1636d24792","specDigest":"9bcd85a13f3b2e901ed1cb0f019c3b7711d1264e0c496ab549756c86f1b85941","provider":"claudeAgent","model":"claude-sonnet-5-6","options":{"effort":"medium"},"run":"run-claudeAgent","status":"completed","specLine":"List the configured alias paths and trace their shared file.","need":{"kind":"approval","ref":"records/approval.md"},"cost":{"prs":1,"lines":20,"reviewRounds":1},"verdict":"proceed"},
        {"id":"shared-file","revision":"spec-v1","ticketDigest":"856fee7986eaa3c6d883367d045fd418ec6289edccf8b015a91c1e1636d24792","specDigest":"9bcd85a13f3b2e901ed1cb0f019c3b7711d1264e0c496ab549756c86f1b85941","provider":"codex","model":"gpt-6.2-sol","options":{"reasoningEffort":"medium"},"run":"run-codex","status":"completed","specLine":"List the configured alias paths and trace their shared file.","need":{"kind":"approval","ref":"records/approval.md"},"cost":{"prs":1,"lines":20,"reviewRounds":1},"verdict":"proceed"}
      ]
    }
  },
  "tickets": [
    {
      "id": "alias-paths",
      "kind": "concept",
      "source":"spec","revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "List the paths the fixture harness reads",
      "exclusions": ["Live harness configuration"],
      "owner": "Fixture maintainer",
      "dependencies": [],
      "target": "Disposable harness fixture",
      "paths": ["fixtures/aliases/**"],
      "testPaths": ["fixtures/aliases/list.test.js"],
      "actions": ["list", "resolve"],
      "acceptanceChecks": ["List both configured alias paths"],
      "falseSuccess": "A single path is shown after resolving both aliases",
      "evidence": ["Command output showing both configured alias paths"],
      "proof": [
        {"requirement": "aliases-resolve", "name": "Both alias paths are listed", "kinds": ["background"],
         "expected": "The log lists both configured alias paths"}
      ]
    },
    {
      "id": "shared-file",
      "kind": "sync",
      "source":"spec","revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "Trace the listed paths to the file they share",
      "exclusions": ["Changes to live files"],
      "owner": "Fixture maintainer",
      "dependencies": ["alias-paths"],
      "target": "Disposable fixture with two aliases to one file",
      "paths": ["fixtures/trace/**"],
      "testPaths": ["fixtures/trace/resolve.test.js"],
      "when": "alias-paths.list",
      "where": "both aliases are listed",
      "then": ["alias-paths.resolve"],
      "acceptanceChecks": ["Resolve both aliases to one underlying file"],
      "falseSuccess": "Both aliases exist but resolve to different files",
      "evidence": ["Command output showing the same resolved file for both"],
      "proof": [
        {"requirement": "aliases-resolve", "name": "Both aliases reach one file", "kinds": ["background"],
         "expected": "The log shows the same resolved file for both"}
      ]
    }
  ]
}
```

The checker reports two tickets covering one accepted requirement. Each
ticket needs at least one requirement, acceptance check and evidence item.
With more than one ticket, each names its `kind`. A `concept` owns `actions`
and depends on no ticket. A `sync` runs `then` actions `when` a concept
action happens and depends on each concept it names. Both kinds need `paths`
and `testPaths` inside them. Run `ticket-check.js --help` for every field.

Each ticket also needs a `proof` list with one entry per requirement: a
readable `name`, the `kinds` of proof the PR must show and the `expected`
result. Use `no-visible-change` alone and with a `reason` when nobody could
notice the change. Set `laterPr` to the exact id of another ticket in this map
when that ticket proves the requirement itself. Settle proof before the votes,
because changing it afterwards makes every vote stale.

Use empty arrays for no dependencies, exclusions, glossary entries or
proposed terms. IDs and revisions are case-sensitive tokens without spaces.
Use `{ "term": "...", "definition": "..." }` objects for both term lists.
Term names ignore case and extra whitespace. When a proposal repeats an
accepted term, its definition must match after collapsing whitespace.

A dependency names a prerequisite ticket in this map. Try making
`alias-paths` depend on `shared-file` to see the cycle. Adding
`unlinked-need` to `requirements` without linking it produces an orphan.
Proposing the accepted definitions with `Target` and `Destination` swapped
produces two conflicts.

Exit `0` means the draft is structurally valid, `1` identifies validation
errors, and `2` indicates a usage or file error. Read back the source
revision and assess the slices and proof yourself. The checker reads only
the local file. If authorized, one publisher writes the chosen tickets to
GitHub for personal work or to Linear via Executor for `defi-com` work,
then verifies the published set.

## Small fix

For a clear one-PR change, start directly in implementation:

```text
$axstack-implement Fix the empty-state message in the list view and verify the rendered result.
```

- New behavior uses strict TDD: capture a meaningful failing test first, then pass it. Accepted structure-preserving refactors keep the same characterization check green before and after.
- Keep commits to **one file per commit**, ~200 lines soft target, Conventional Commits headers and body lines `<=72` characters.
- One cross-lab `axstack-reviewer` verifies the exact head and base per round. Stalls trigger [Council recovery](workflows.md#review-recovery).
- Authorized green own PRs below staging auto-merge with `--merge` after independent approval and all checks. Sensitive paths receive enhanced review. Explicit repository holds remain binding. Staging or higher and live effects require human consent.

## Review a PR

For a peer PR:

```text
$axstack-review Review this pull request: <PR URL>
```

- One cross-lab `axstack-reviewer` (`high`) inspects the exact head SHA and attaches a 1-line user-harm proof to every blocking finding.
- Peer PRs are never auto-merged; findings bind to the reviewed head.
- For report-only codebase improvements without editing code, run `$axstack-review Find evidenced improvements in <paths> at <SHA>`.

## Debug and performance

- **Debug:** `$axstack-debug Diagnose this failure and build a failing check: <symptom>`. Isolates root cause with a reproducible red loop and hands off a bounded repair to `axstack-implement` without silently landing code.
- **Performance:** `$axstack-perf Make <operation> faster with measured baselines.` Routes measured optimization through debug, review, or implement with before/after numbers.

## Explain and publish

- **Explain:** `$axstack-explain Explain how <subsystem> works.` Diagram-led explanations default to prose and native Mermaid fences in chat (`mermaid-check.js`); non-diagram visuals default to checked inline T3 pages. Every Explain visual gets independent cross-lab review; interactive pages also get an `axstack-verifier` pass.
- **Publish:** `$axstack-publish Publish this checked Explain article (<private|public>).` Builds standalone dark Neon HTML verified at 360, 390, 728, and 1440px with exact-byte review under explicit per-request private or public audience authority.
- **Anatomy:** `$axstack-anatomy Build an isometric figure of <subject>.` Opt-in only for explicit isometric or physical-object figures using the vendored Bun anatomy kit.

## Release

Under recorded release and host-mutation authority:

1. Bump the version in `chore(release): vX.Y.Z` and merge the release PR once CI and review pass.
2. Push the signed `vX.Y.Z` tag to trigger `.github/workflows/publish.yml`. Never run `npm publish` locally.
3. Verify the published npm version, then run the 5-host reinstall and verification flow across `io`, `iobook`, `iobox`, `iosatellite`, and `axat-vps`. See [Release reinstall](host-operations.md#release-reinstall).
