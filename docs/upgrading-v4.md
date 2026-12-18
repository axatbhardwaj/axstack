# Upgrading to Axstack 4.0.0

Axstack 4.0.0 is a major release because three helpers now reject inputs
that 3.0.2 accepted. No command or flag was removed.

| Helper | 3.0.2 input on 4.0.0 | Smallest fix |
|---|---|---|
| `ticket-check.js` | exit 1 | Add `designDiagram`; with several tickets also add `kind` and its fields |
| `axstack pr facts` | exit 2 | Add `baseRefOid`, a full review marker and `--evidence` |
| `axstack dispatch --council --evidence` | exit 2 | Put the seat rules in the `brief` and the `packet` |

Each section shows a 3.0.2 input, what 4.0.0 reports, and an input that
passes. `tests/workflows/upgrading-v4.test.js` writes every JSON block on
this page and runs every command against the real helpers.

Run the commands from a source checkout. With installed skills, use the
`axstack/scripts/` directory under your skills directory. The placeholders
stand for your own values:

- `$REPO`, `$BASE`, `$HEAD`: the repository path and the full PR base and
  head SHAs.
- `$DIGEST`: the `digest` that `axstack pr review` prints for that range.
- `$PACKET_DIGEST`, `$BRIEF_DIGEST`: the SHA-256 hex of the `packet` and
  `brief` text.

## Ticket drafts

### One ticket

This 3.0.2 draft has no `designDiagram`.

```json ticket-one-before.json
{
  "acceptedRevision": "spec-v1",
  "requirements": ["aliases-resolve"],
  "glossary": [],
  "proposedTerms": [],
  "tickets": [
    {
      "id": "alias-paths",
      "revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "List the paths the fixture harness reads",
      "exclusions": [],
      "owner": "Fixture maintainer",
      "dependencies": [],
      "target": "Disposable harness fixture",
      "acceptanceChecks": ["List both configured alias paths"],
      "falseSuccess": "A single path is shown after resolving both aliases",
      "evidence": ["Command output showing both configured alias paths"]
    }
  ]
}
```

```sh exit=1
bun skills/axstack/scripts/ticket-check.js ticket-one-before.json
```

```text
designDiagram does not match the generated diagram; run ticket-check --mermaid <draft>
```

A single ticket needs only `designDiagram`. Its `kind`, `paths` and
`testPaths` stay optional. Print the diagram with `--mermaid` and store the
output as the `designDiagram` string.

```json ticket-one-after.json
{
  "acceptedRevision": "spec-v1",
  "requirements": ["aliases-resolve"],
  "glossary": [],
  "proposedTerms": [],
  "tickets": [
    {
      "id": "alias-paths",
      "revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "List the paths the fixture harness reads",
      "exclusions": [],
      "owner": "Fixture maintainer",
      "dependencies": [],
      "target": "Disposable harness fixture",
      "acceptanceChecks": ["List both configured alias paths"],
      "falseSuccess": "A single path is shown after resolving both aliases",
      "evidence": ["Command output showing both configured alias paths"]
    }
  ],
  "designDiagram": "---\nconfig:\n  layout: elk\n  flowchart:\n    nodeSpacing: 90\n    rankSpacing: 110\n---\nflowchart TB\n  accTitle: Ticket map spec-v1\n  accDescr: Concept tickets carry their requirement links. Sync tickets join the concept actions they name. Matrix n/a.\n  subgraph Tickets\n    tkt_alias_paths[\"alias-paths<br/>aliases-resolve\"]\n  end\n"
}
```

```sh exit=0
bun skills/axstack/scripts/ticket-check.js ticket-one-after.json --mermaid
bun skills/axstack/scripts/ticket-check.js ticket-one-after.json
```

### Several tickets

With two or more tickets, each ticket names its `kind`.

```json ticket-two-before.json
{
  "acceptedRevision": "spec-v1",
  "requirements": ["aliases-resolve"],
  "glossary": [],
  "proposedTerms": [],
  "tickets": [
    {
      "id": "alias-paths",
      "revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "List the paths the fixture harness reads",
      "exclusions": [],
      "owner": "Fixture maintainer",
      "dependencies": [],
      "target": "Disposable harness fixture",
      "acceptanceChecks": ["List both configured alias paths"],
      "falseSuccess": "A single path is shown after resolving both aliases",
      "evidence": ["Command output showing both configured alias paths"]
    },
    {
      "id": "shared-file",
      "revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "Trace the listed paths to the file they share",
      "exclusions": [],
      "owner": "Fixture maintainer",
      "dependencies": ["alias-paths"],
      "target": "Disposable fixture with two aliases to one file",
      "acceptanceChecks": ["Resolve both aliases to one underlying file"],
      "falseSuccess": "Both aliases exist but resolve to different files",
      "evidence": ["Command output showing the same resolved file for both"]
    }
  ]
}
```

```sh exit=1
bun skills/axstack/scripts/ticket-check.js ticket-two-before.json
```

```text
tickets[0].kind must be concept or sync
tickets[1].kind must be concept or sync
```

- A `concept` owns `actions` and depends on no ticket.
- A `sync` runs its `then` actions `when` a concept action happens. It
  depends on each concept it names.
- Both kinds need `paths` and `testPaths` that their own `paths` match.
- The draft still needs `designDiagram`.

Run `ticket-check.js --help` for every field.

```json ticket-two-after.json
{
  "acceptedRevision": "spec-v1",
  "requirements": ["aliases-resolve"],
  "glossary": [],
  "proposedTerms": [],
  "tickets": [
    {
      "id": "alias-paths",
      "kind": "concept",
      "revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "List the paths the fixture harness reads",
      "exclusions": [],
      "owner": "Fixture maintainer",
      "dependencies": [],
      "target": "Disposable harness fixture",
      "paths": ["fixtures/aliases/**"],
      "testPaths": ["fixtures/aliases/list.test.js"],
      "actions": ["list", "resolve"],
      "acceptanceChecks": ["List both configured alias paths"],
      "falseSuccess": "A single path is shown after resolving both aliases",
      "evidence": ["Command output showing both configured alias paths"]
    },
    {
      "id": "shared-file",
      "kind": "sync",
      "revision": "spec-v1",
      "requirementIds": ["aliases-resolve"],
      "outcome": "Trace the listed paths to the file they share",
      "exclusions": [],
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
      "evidence": ["Command output showing the same resolved file for both"]
    }
  ],
  "designDiagram": "---\nconfig:\n  layout: elk\n  flowchart:\n    nodeSpacing: 90\n    rankSpacing: 110\n---\nflowchart TB\n  accTitle: Ticket map spec-v1\n  accDescr: Concept tickets carry their requirement links. Sync tickets join the concept actions they name. Matrix uncoupled.\n  subgraph Concepts\n    tkt_alias_paths[\"alias-paths<br/>aliases-resolve\"]\n  end\n  subgraph Syncs\n    tkt_shared_file[\"shared-file<br/>aliases-resolve\"]\n  end\n  tkt_alias_paths -->|\"list\"| tkt_shared_file\n  tkt_shared_file -->|\"resolve\"| tkt_alias_paths\n"
}
```

```sh exit=0
bun skills/axstack/scripts/ticket-check.js ticket-two-after.json --mermaid
bun skills/axstack/scripts/ticket-check.js ticket-two-after.json
```

## PR facts

This 3.0.2 snapshot carries a short review marker and no base SHA.

```json pr-before.json
{
  "headRefOid": "$HEAD",
  "authorLabs": ["claude"],
  "unresolvedThreads": 0,
  "checks": [{"name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}],
  "comments": [{"body": "<!-- axstack-review r=1 sha=$HEAD lab=openai -->"}]
}
```

```sh exit=2
axstack pr facts --repo $REPO --base $BASE --head $HEAD --pr-file pr-before.json --effect below-staging --json
```

```text
"full-review":{"status":"unknown"
"entrypoint-evidence":{"status":"unknown"
"author-isolation":{"status":"unknown"
"logical-scope":{"status":"unknown"
```

Four review terms now need proof:

1. Run `axstack pr review` for the reviewed range and keep its `digest`.
2. Put `baseRefOid` in the snapshot. The review marker names the full head,
   the base, `scope=full` and that digest.
3. Pass the proof in a separate `--evidence` file:
   - `entrypoints` covers every changed non-test path with its entry line,
     the test lines and a zero exit at the head;
   - `isolation` lists parallel writers, or no groups;
   - `logicalScope` holds the maintenance sweeper result for the same digest.
4. Keep `--effect below-staging` only when the merge has no staging or live
   effect.

Run `axstack pr facts --help` for every field.

```sh exit=0
axstack pr review --repo $REPO --base $BASE --head $HEAD --json
```

```json pr-after.json
{
  "headRefOid": "$HEAD",
  "baseRefOid": "$BASE",
  "authorLabs": ["claude"],
  "unresolvedThreads": 0,
  "checks": [{"name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS"}],
  "comments": [{"body": "<!-- axstack-review r=1 sha=$HEAD lab=openai base=$BASE scope=full digest=$DIGEST -->"}]
}
```

```json evidence.json
{
  "entrypoints": [{
    "subsystem": "greeting",
    "paths": ["src/greet.js"],
    "entrypoint": {"path": "src/greet.js", "line": 1},
    "tests": [{"path": "tests/greet.test.js", "start": 1, "end": 1}],
    "command": "bun test tests/greet.test.js",
    "result": {"head": "$HEAD", "exitCode": 0}
  }],
  "isolation": {"groups": []},
  "logicalScope": {
    "digest": "$DIGEST",
    "run": "sweeper-run-1",
    "status": "completed",
    "provider": "claudeAgent",
    "model": "claude-haiku-5-5",
    "effort": "medium",
    "verdict": "one",
    "splitPoints": [],
    "reason": "One greeting change and its test."
  }
}
```

```sh exit=0
axstack pr facts --repo $REPO --base $BASE --head $HEAD --pr-file pr-after.json --evidence evidence.json --effect below-staging --json
```

## Council evidence

This 3.0.2 record has no `brief`, and its `packet` lacks the seat rules.

```json council-before.json
{
  "format": "axstack-council-evidence/1",
  "phase": "recovery",
  "briefDigest": "$BRIEF_DIGEST",
  "packetDigest": "$PACKET_DIGEST",
  "packet": "## A\none\n## B\ntwo\n## C\nthree",
  "proposals": [
    {"label": "A", "lab": "claude", "model": "claude-fable-5-2", "effort": "high", "run": "proposal-run-1", "briefDigest": "$BRIEF_DIGEST"},
    {"label": "B", "lab": "openai", "model": "gpt-6.3-astra", "effort": "high", "run": "proposal-run-2", "briefDigest": "$BRIEF_DIGEST"},
    {"label": "C", "lab": "google", "model": "gemini-4-neon", "effort": "high", "run": "proposal-run-3", "briefDigest": "$BRIEF_DIGEST"}
  ],
  "judges": [
    {"lab": "claude", "model": "claude-fable-5-2", "effort": "high", "run": "judge-run-1", "packetDigest": "$PACKET_DIGEST", "rank": ["B", "C", "A"], "objections": [{"label": "A", "evidence": "The proposal omits a rollback check."}], "strongestIdea": "Run the guide in CI."},
    {"lab": "openai", "model": "gpt-6.3-astra", "effort": "high", "run": "judge-run-2", "packetDigest": "$PACKET_DIGEST", "rank": ["A", "C", "B"], "objections": [{"label": "B", "evidence": "The proposal skips the old release."}], "strongestIdea": "Pin the rebase base."},
    {"lab": "google", "model": "gemini-4-neon", "effort": "high", "run": "judge-run-3", "packetDigest": "$PACKET_DIGEST", "rank": ["B", "A", "C"], "objections": [{"label": "C", "evidence": "The proposal names a stopped path."}], "strongestIdea": "Keep the release commit last."}
  ]
}
```

```sh exit=2
axstack dispatch --council --phase recovery --evidence council-before.json --json
```

```text
brief must contain seatRules verbatim
packet must contain seatRules verbatim
```

`axstack dispatch --council` prints `seatRules`. Copy that sentence
verbatim into both the frozen `brief` and the judging `packet`, and record
each digest from the text that contains it. Pass the same `--phase` the
Council ran under.

```json council-after.json
{
  "format": "axstack-council-evidence/1",
  "phase": "recovery",
  "briefDigest": "$BRIEF_DIGEST",
  "packetDigest": "$PACKET_DIGEST",
  "brief": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\nRecover the release PR.",
  "packet": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\n## A\none\n## B\ntwo\n## C\nthree",
  "proposals": [
    {"label": "A", "lab": "claude", "model": "claude-fable-5-2", "effort": "high", "run": "proposal-run-1", "briefDigest": "$BRIEF_DIGEST"},
    {"label": "B", "lab": "openai", "model": "gpt-6.3-astra", "effort": "high", "run": "proposal-run-2", "briefDigest": "$BRIEF_DIGEST"},
    {"label": "C", "lab": "google", "model": "gemini-4-neon", "effort": "high", "run": "proposal-run-3", "briefDigest": "$BRIEF_DIGEST"}
  ],
  "judges": [
    {"lab": "claude", "model": "claude-fable-5-2", "effort": "high", "run": "judge-run-1", "packetDigest": "$PACKET_DIGEST", "rank": ["B", "C", "A"], "objections": [{"label": "A", "evidence": "The proposal omits a rollback check."}], "strongestIdea": "Run the guide in CI."},
    {"lab": "openai", "model": "gpt-6.3-astra", "effort": "high", "run": "judge-run-2", "packetDigest": "$PACKET_DIGEST", "rank": ["A", "C", "B"], "objections": [{"label": "B", "evidence": "The proposal skips the old release."}], "strongestIdea": "Pin the rebase base."},
    {"lab": "google", "model": "gemini-4-neon", "effort": "high", "run": "judge-run-3", "packetDigest": "$PACKET_DIGEST", "rank": ["B", "A", "C"], "objections": [{"label": "C", "evidence": "The proposal names a stopped path."}], "strongestIdea": "Keep the release commit last."}
  ]
}
```

```sh exit=0
axstack dispatch --council --phase recovery --evidence council-after.json --json
```
