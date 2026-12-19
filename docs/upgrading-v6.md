# Upgrading to Axstack 6.0.0

Axstack 6.0.0 is a major release because six commands check their input
more strictly. Inputs that passed on 5.0.0 can now fail. No command or flag
was removed, and the [v5 upgrade guide](upgrading-v5.md) still applies. Every
other change since 5.0.0 adds a command, flag, mode or output field, or
accepts input that 5.0.0 rejected.

| Check | 5.0.0 input on 6.0.0 | Fix |
|---|---|---|
| `axstack dispatch --capabilities` | exit 1 | Give every provider the full shape below |
| `axstack dispatch --now` | exit 1 | Use RFC 3339 with seconds and `Z`, `+HH:MM` or `+HHMM` |
| `axstack fleet facts` with `hosts` | exit 1 | Drop `hosts`, or give each host a `card` object |
| `mermaid-check.js --overview` and `ticket-check.js --spec` | exit 1 | Draw labeled TB tiers and complete all three spec views |
| Council packet with a model credit | exit 2 | Remove the credit and judge the packet again |
| `axstack bind` with other flags and `--help` | exit 1 | Run `axstack bind --help` alone |
| `axstack state` with other flags and `--help` | exit 1 | Run `axstack state --help` alone |

Each stricter check runs before the step that decided the 5.0.0 result, so
that its exit also replaces a 5.0.0 hold (exit 2) or a missing Chromium
(exit 3). A missing Pele renderer still exits 3 first, and `--figure-out`
skips the label-size check. The test keeps one line for every check and
every 5.0.0 exit it replaces, so that a missing case fails the build.

Two outputs also changed:
- **Council reread:** when a well-formed first capabilities read lacks a
  seat, because the provider is absent, the model or option is missing, or
  `canRunChildTask` is `false`, `axstack dispatch --council` still exits 2.
  It now prints `action: "reread"` where 5.0.0 printed `action: "held"`.
  Rerun with `--capabilities-reread FILE` at least 30 seconds later. Routing,
  driver and policy gaps still print `held`. A provider without the
  `canRunChildTask` boolean is malformed and exits 1.
- **Figure viewers:** `mermaid-check.js --figure-out` adds a zoom viewer
  above 25 drawn edges or the available width. It no longer counts
  invisible links.

Each section shows a 5.0.0 input, what 6.0.0 reports, and the fix.
`tests/workflows/upgrading-v6.test.js` writes every file on this page and runs
every command against the real helpers.

## Dispatch inputs

`settings.json` and `usage.json` keep dispatch offline. Each capabilities file
below lists a provider in a shape that 5.0.0 ignored because dispatch did not
pick it.

```json settings.json
{"providerInstances": {"codex": {"driver": "codex", "enabled": true}}}
```

```json usage.json
[{"id": "hub", "kind": "cliproxy", "checkedAt": "2026-12-12T12:00:00Z", "accounts": [
  {"id": "x1", "driver": "codex", "usageLimits": {"checkedAt": "2026-12-12T12:00:00Z",
    "windows": [{"id": "primary", "kind": "weekly", "label": "primary", "usedPercent": 20,
      "resetsAt": "2026-12-16T00:00:00Z", "windowDurationMins": 10080}],
    "notApplicable": {"session": "verified Codex weekly-only response"}}}]}]
```

```json capabilities-before.json
{"providers": [
  {"providerInstanceId": "codex", "driverKind": "codex", "canRunChildTask": true, "canRunCrossProviderChildTask": true,
   "models": [{"id": "gpt-6.3-astra", "options": [{"id": "reasoningEffort", "values": ["high"]}]}]},
  {"providerInstanceId": "opencode", "driverKind": "opencode"}
]}
```

```json capabilities-parent.json
{"inheritedProviderInstanceId": 7, "providers": [{"providerInstanceId": "codex", "driverKind": "codex", "canRunChildTask": true, "canRunCrossProviderChildTask": true, "models": [{"id": "gpt-6.3-astra", "options": [{"id": "reasoningEffort", "values": ["high"]}]}]}]}
```

```json capabilities-driver.json
{"providers": [{"providerInstanceId": "codex", "driverKind": "codex", "canRunChildTask": true, "canRunCrossProviderChildTask": true, "models": [{"id": "gpt-6.3-astra", "options": [{"id": "reasoningEffort", "values": ["high"]}]}]}, {"providerInstanceId": "opencode", "canRunChildTask": false, "canRunCrossProviderChildTask": false, "driverKind": null, "models": []}]}
```

```json capabilities-model.json
{"providers": [{"providerInstanceId": "codex", "driverKind": "codex", "canRunChildTask": true, "canRunCrossProviderChildTask": true, "models": [{"id": "gpt-6.3-astra", "options": [{"id": "reasoningEffort", "values": ["high"]}]}]}, {"providerInstanceId": "opencode", "canRunChildTask": false, "canRunCrossProviderChildTask": false, "driverKind": "opencode", "models": [{"id": " "}]}]}
```

```json capabilities-options.json
{"providers": [{"providerInstanceId": "codex", "driverKind": "codex", "canRunChildTask": true, "canRunCrossProviderChildTask": true, "models": [{"id": "gpt-6.3-astra", "options": [{"id": "reasoningEffort", "values": ["high"]}]}]}, {"providerInstanceId": "opencode", "canRunChildTask": false, "canRunCrossProviderChildTask": false, "driverKind": "opencode", "models": [{"id": "big-pickle", "options": {"effort": "high"}}]}]}
```

```sh exit=1 before=0 check=dispatch-capabilities
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities-before.json --now 2026-12-12T12:00:00Z --json
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities-parent.json --now 2026-12-12T12:00:00Z --json
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities-driver.json --now 2026-12-12T12:00:00Z --json
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities-model.json --now 2026-12-12T12:00:00Z --json
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities-options.json --now 2026-12-12T12:00:00Z --json
```

```text
dispatch: --capabilities
```

6.0.0 checks the whole file, not only the provider it picks:
- `inheritedProviderInstanceId`, when present, is a string or `null`.
- Each provider has a unique non-empty `providerInstanceId`.
- Each provider has `canRunChildTask` and `canRunCrossProviderChildTask`
  booleans and a `models` array, which may be empty.
- A `driverKind`, when present, is a non-empty string.
- Model ids are unique non-empty strings.
- A model's `options` is absent, `null` or an array of entries with a unique
  id and string or boolean `values`.

```json capabilities.json
{"providers": [
  {"providerInstanceId": "codex", "driverKind": "codex", "canRunChildTask": true, "canRunCrossProviderChildTask": true,
   "models": [{"id": "gpt-6.3-astra", "options": [{"id": "reasoningEffort", "values": ["high"]}]}]},
  {"providerInstanceId": "opencode", "driverKind": "opencode", "canRunChildTask": false, "canRunCrossProviderChildTask": false,
   "models": []}
]}
```

`--now` takes only RFC 3339 times with seconds, a zone and a real calendar
date. A date alone, or a time without a zone, exits 1.

```sh exit=1 before=0 check=dispatch-now
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities.json --now 2026-12-12 --json
```

```text
invalid --now: use RFC 3339 with Z, +HH:MM or +HHMM
```

6.0.0 reads and checks every capabilities file and `--now` while parsing,
before any hold or probe. So a request that 5.0.0 held with exit 2, such as a
review round past the limit, now exits 1 when either input is malformed or
the capabilities file is missing.

```sh exit=1 before=2 check=dispatch-capabilities
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities-before.json --now 2026-12-12T12:00:00Z --round 9 --json
```

```text
--capabilities provider opencode needs a canRunChildTask boolean
```

```sh exit=1 before=2 check=dispatch-capabilities
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities missing.json --now 2026-12-12T12:00:00Z --round 9 --json
```

```text
ENOENT
```

```sh exit=1 before=2 check=dispatch-now
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities.json --now 2026-12-12 --round 9 --json
```

```text
invalid --now: use RFC 3339 with Z, +HH:MM or +HHMM
```

```sh exit=0
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities.json --now 2026-12-12T12:00:00Z --json
```

## Fleet snapshots with hosts

5.0.0 ignored a `hosts` field in a fleet snapshot. 6.0.0 reads it for
`axstack fleet view`, so it must be a list of host records with a `card`
object. This snapshot lists bare host names.

```json fleet-before.json
{
  "observedAt": "2026-12-12T12:00:00Z",
  "hosts": [
    "io",
    "vps"
  ],
  "rows": [
    {
      "id": "s",
      "threadId": "t",
      "statusLine": "axstack-status/1 spec=s@1 state=done prs=https://github.com/example/app/pull/1@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:ok wait=https://github.com/example/app/pull/1 hold=- next=report back",
      "authority": {
        "sourceThreadId": "owner",
        "quote": "only read"
      },
      "relayedEventIds": []
    }
  ],
  "threads": [
    {
      "id": "owner",
      "parentId": null,
      "state": "running",
      "messages": [
        "Please only read."
      ]
    },
    {
      "id": "t",
      "parentId": null,
      "state": "idle"
    }
  ],
  "prs": [
    {
      "url": "https://github.com/example/app/pull/1",
      "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "checks": [
        {
          "name": "ci",
          "status": "completed",
          "conclusion": "success"
        }
      ]
    }
  ],
  "watches": [
    "https://github.com/example/app/pull/1"
  ],
  "events": []
}
```

```sh exit=1 before=0 check=fleet-hosts
axstack fleet facts --snapshot fleet-before.json --now 2026-12-12T12:00:00Z
```

```text
invalid snapshot shape
```

The shape check runs before the freshness and row checks. So a snapshot that
5.0.0 held with exit 2, here because it has no rows, now exits 1.

```json fleet-hold-before.json
{
  "observedAt": "2026-12-12T12:00:00Z",
  "hosts": [
    "io",
    "vps"
  ],
  "rows": [],
  "threads": [
    {
      "id": "owner",
      "parentId": null,
      "state": "running",
      "messages": [
        "Please only read."
      ]
    },
    {
      "id": "t",
      "parentId": null,
      "state": "idle"
    }
  ],
  "prs": [
    {
      "url": "https://github.com/example/app/pull/1",
      "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "checks": [
        {
          "name": "ci",
          "status": "completed",
          "conclusion": "success"
        }
      ]
    }
  ],
  "watches": [
    "https://github.com/example/app/pull/1"
  ],
  "events": []
}
```

```sh exit=1 before=2 check=fleet-hosts
axstack fleet facts --snapshot fleet-hold-before.json --now 2026-12-12T12:00:00Z
```

```text
invalid snapshot shape
```

Drop `hosts` when you have no host cards to give `fleet view`.

```json fleet.json
{
  "observedAt": "2026-12-12T12:00:00Z",
  "rows": [
    {
      "id": "s",
      "threadId": "t",
      "statusLine": "axstack-status/1 spec=s@1 state=done prs=https://github.com/example/app/pull/1@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:ok wait=https://github.com/example/app/pull/1 hold=- next=report back",
      "authority": {
        "sourceThreadId": "owner",
        "quote": "only read"
      },
      "relayedEventIds": []
    }
  ],
  "threads": [
    {
      "id": "owner",
      "parentId": null,
      "state": "running",
      "messages": [
        "Please only read."
      ]
    },
    {
      "id": "t",
      "parentId": null,
      "state": "idle"
    }
  ],
  "prs": [
    {
      "url": "https://github.com/example/app/pull/1",
      "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "checks": [
        {
          "name": "ci",
          "status": "completed",
          "conclusion": "success"
        }
      ]
    }
  ],
  "watches": [
    "https://github.com/example/app/pull/1"
  ],
  "events": []
}
```

```sh exit=0
axstack fleet facts --snapshot fleet.json --now 2026-12-12T12:00:00Z
```

## Overviews that were dense

An overview with more than 25 edges is dense. A dense overview may run LR,
may skip tiers and keeps natural-size labels. 5.0.0 counted invisible `~~~`
links toward the 25, while 6.0.0 counts only drawn edges. An overview that was
dense only through invisible links now meets the ordinary rules: TB, at least
one labeled tier, and labels of at least 12px at 860px.
For spec handoff, `ticket-check.js --spec` runs `mermaid-check.js --spec`.
Put the ELK C4 container flowchart TB first and give it a named boundary,
typed nodes and labeled relationships. Follow it with two views in either order,
a state diagram with a transition and a sequence diagram with messages
on labeled alt and else paths. Explain
each view in a separate section, so that reviewers can compare the
written contract with the diagrams.

This LR overview has 12 drawn edges and 14 invisible links.

````markdown overview-before.md
# Release path

### Release system

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart LR
  accTitle: Release path
  accDescr: Each release step hands off to the next.
  s0["Intake"] --> s1["Plan"]
  s1["Plan"] --> s2["Draft"]
  s2["Draft"] --> s3["Review"]
  s3["Review"] --> s4["Repair"]
  s4["Repair"] --> s5["Recheck"]
  s5["Recheck"] --> s6["Merge"]
  s6["Merge"] --> s7["Tag"]
  s7["Tag"] --> s8["Publish"]
  s8["Publish"] --> s9["Install"]
  s9["Install"] --> s10["Verify"]
  s10["Verify"] --> s11["Report"]
  s11["Report"] --> s12["Close"]
  s0 ~~~ s3
  s1 ~~~ s4
  s2 ~~~ s5
  s3 ~~~ s6
  s4 ~~~ s7
  s5 ~~~ s8
  s6 ~~~ s9
  s7 ~~~ s10
  s8 ~~~ s11
  s9 ~~~ s12
  s10 ~~~ s0
  s11 ~~~ s1
  s12 ~~~ s2
  s13 ~~~ s3
```

The release moves from intake through review to installation.

### Release state

A failed review returns the draft for repair before another check.

```mermaid
---
config:
  layout: elk
---
stateDiagram-v2
  accTitle: Release state
  accDescr: Review accepts the draft or requests repairs.
  Draft --> Reviewed: Pass
  Draft --> Repair: Fail
  Repair --> Draft: Revise
```

### Review exchange

The reviewer tells the driver whether to proceed or repair the draft.

```mermaid
---
config:
  sequence:
    actorMargin: 50
    messageMargin: 42
---
sequenceDiagram
  accTitle: Review exchange
  accDescr: The driver submits the draft and receives a decision.
  Driver->>Reviewer: Check draft
  alt Checks pass
    Reviewer-->>Driver: Proceed
  else Checks fail
    Reviewer-->>Driver: Repair draft
  end
```

````

```sh exit=1 before=0 check=overview-shape
bun skills/axstack/scripts/mermaid-check.js --overview overview-before.md
bun skills/axstack/scripts/ticket-check.js --spec overview-before.md
```

```text
overview block 1 must be a flowchart TB unless a dense overview uses LR
```

The same overview in TB still has no tier.

````markdown overview-flat.md
# Release path

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart TB
  accTitle: Release path
  accDescr: Each release step hands off to the next.
  s0["Intake"] --> s1["Plan"]
  s1["Plan"] --> s2["Draft"]
  s2["Draft"] --> s3["Review"]
  s3["Review"] --> s4["Repair"]
  s4["Repair"] --> s5["Recheck"]
  s5["Recheck"] --> s6["Merge"]
  s6["Merge"] --> s7["Tag"]
  s7["Tag"] --> s8["Publish"]
  s8["Publish"] --> s9["Install"]
  s9["Install"] --> s10["Verify"]
  s10["Verify"] --> s11["Report"]
  s11["Report"] --> s12["Close"]
  s0 ~~~ s3
  s1 ~~~ s4
  s2 ~~~ s5
  s3 ~~~ s6
  s4 ~~~ s7
  s5 ~~~ s8
  s6 ~~~ s9
  s7 ~~~ s10
  s8 ~~~ s11
  s9 ~~~ s12
  s10 ~~~ s0
  s11 ~~~ s1
  s12 ~~~ s2
  s13 ~~~ s3
```
````

```sh exit=1 before=0 check=overview-shape
bun skills/axstack/scripts/mermaid-check.js --overview overview-flat.md
```

```text
overview block 1 must have at least one subgraph
```

This TB overview fans one node out to 20 checks, and it has six invisible
links. Without the dense exemption its labels shrink below 12px.

````markdown overview-wide.md
# Release checks

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart TB
  accTitle: Release checks
  accDescr: One release fans out to its checks.
  subgraph Release
    r["Release candidate"]
  end
  subgraph Checks
    c0["Lint check"]
    c1["Types check"]
    c2["Unit check"]
    c3["Install check"]
    c4["Pack check"]
    c5["Docs check"]
    c6["Prose check"]
    c7["Links check"]
    c8["Diagrams check"]
    c9["Bundles check"]
    c10["Secrets check"]
    c11["Licenses check"]
    c12["Hosts check"]
    c13["Timers check"]
    c14["Skills check"]
    c15["Context check"]
    c16["Quota check"]
    c17["Fleet check"]
    c18["Council check"]
    c19["Guides check"]
  end
  r --> c0
  r --> c1
  r --> c2
  r --> c3
  r --> c4
  r --> c5
  r --> c6
  r --> c7
  r --> c8
  r --> c9
  r --> c10
  r --> c11
  r --> c12
  r --> c13
  r --> c14
  r --> c15
  r --> c16
  r --> c17
  r --> c18
  r --> c19
  c0 ~~~ c1
  c1 ~~~ c2
  c2 ~~~ c3
  c3 ~~~ c4
  c4 ~~~ c5
  c5 ~~~ c6
```
````

```sh exit=1 before=0 check=overview-labels
bun skills/axstack/scripts/mermaid-check.js --overview overview-wide.md
```

```text
is below 12px at 860px; restructure the view
```

With `--svg-out` or `--figure-out` and no Chromium, 5.0.0 exited 3 before
checking these overviews. 6.0.0 checks first: the LR and untiered overviews
exit 1 with either flag, and the wide overview exits 1 with `--svg-out`. It
still exits 3 with `--figure-out`, because figure export skips the label-size
check. A missing Pele renderer exits 3 on both versions.

Draw the overview TB with labeled tiers of about five nodes each, and drop
the invisible links that only spaced the old layout.

````markdown overview.md
# Release path

### Release system

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart TB
  accTitle: Release path
  accDescr: The driver requests review before publishing.
  subgraph Release
    driver["Driver (agent)"]
    reviewer["Reviewer (agent)"]
    registry["Registry (store)"]
  end
  driver -->|sends draft| reviewer
  reviewer -->|returns decision| driver
  driver -->|publishes release| registry
```

The driver waits for review before publishing to the registry.

### Release state

A failed review returns the draft for repair before another check.

```mermaid
---
config:
  layout: elk
---
stateDiagram-v2
  accTitle: Release state
  accDescr: Review accepts the draft or requests repairs.
  Draft --> Reviewed: Pass
  Draft --> Repair: Fail
  Repair --> Draft: Revise
```

### Review exchange

The reviewer tells the driver whether to proceed or repair the draft.

```mermaid
---
config:
  sequence:
    actorMargin: 50
    messageMargin: 42
---
sequenceDiagram
  accTitle: Review exchange
  accDescr: The driver submits the draft and receives a decision.
  Driver->>Reviewer: Check draft
  alt Checks pass
    Reviewer-->>Driver: Proceed
  else Checks fail
    Reviewer-->>Driver: Repair draft
  end
```

````

```sh exit=0
bun skills/axstack/scripts/mermaid-check.js --overview overview.md
bun skills/axstack/scripts/ticket-check.js --spec overview.md
```

## Council packet credits

The anonymous judging packet must not credit a model. 5.0.0 caught
"Generated by" and "Generated with" followed by one space. 6.0.0 catches
"Generated by", "with" or "using" joined by spaces or punctuation, such as
"Generated-by", when a model or lab name follows within three words on the
same line and in the same sentence. A `Co-Authored-By:` trailer is still
caught, and a co-author line without a colon is caught only when a model or
lab name follows it directly. Credits that 6.0.0 no longer flags are under
Relaxed inputs.

```json council-before.json
{
  "format": "axstack-council-evidence/1",
  "phase": "recovery",
  "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98",
  "packetDigest": "5a034f6b953ae10f6b9d70bdf380adbd56abd671db2a4ab037ee384da4e73ad8",
  "brief": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\nRecover the release PR.",
  "packet": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\n## A\none\nGenerated using Claude Opus.\n## B\ntwo\n## C\nthree",
  "proposals": [
    {
      "label": "A",
      "lab": "claude",
      "model": "claude-fable-5-2",
      "effort": "high",
      "run": "proposal-run-1",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    },
    {
      "label": "B",
      "lab": "openai",
      "model": "gpt-6.3-astra",
      "effort": "high",
      "run": "proposal-run-2",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    },
    {
      "label": "C",
      "lab": "google",
      "model": "gemini-4-neon",
      "effort": "high",
      "run": "proposal-run-3",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    }
  ],
  "judges": [
    {
      "lab": "claude",
      "model": "claude-fable-5-2",
      "effort": "high",
      "run": "judge-run-1",
      "packetDigest": "5a034f6b953ae10f6b9d70bdf380adbd56abd671db2a4ab037ee384da4e73ad8",
      "rank": [
        "B",
        "C",
        "A"
      ],
      "objections": [
        {
          "label": "A",
          "evidence": "The proposal omits a rollback check."
        }
      ],
      "strongestIdea": "Run the guide in CI."
    },
    {
      "lab": "openai",
      "model": "gpt-6.3-astra",
      "effort": "high",
      "run": "judge-run-2",
      "packetDigest": "5a034f6b953ae10f6b9d70bdf380adbd56abd671db2a4ab037ee384da4e73ad8",
      "rank": [
        "A",
        "C",
        "B"
      ],
      "objections": [
        {
          "label": "B",
          "evidence": "The proposal skips the old release."
        }
      ],
      "strongestIdea": "Pin the rebase base."
    },
    {
      "lab": "google",
      "model": "gemini-4-neon",
      "effort": "high",
      "run": "judge-run-3",
      "packetDigest": "5a034f6b953ae10f6b9d70bdf380adbd56abd671db2a4ab037ee384da4e73ad8",
      "rank": [
        "B",
        "A",
        "C"
      ],
      "objections": [
        {
          "label": "C",
          "evidence": "The proposal names a stopped path."
        }
      ],
      "strongestIdea": "Keep the release commit last."
    }
  ]
}
```

```sh exit=2 before=0 check=council-credit
axstack dispatch --council --phase recovery --evidence council-before.json --json
```

```text
attribution leak in the anonymous packet
```

Remove the credit from the packet. The judges ranked the old packet, so run
three fresh judges on the corrected packet. Record their new runs and the new
`packetDigest`. The proposals stand, because the brief did not change.
Reusing the old judge runs passes this offline check, but it breaks the
Council rule that judgments come from fresh T3 runs on the exact packet.

```json council.json
{
  "format": "axstack-council-evidence/1",
  "phase": "recovery",
  "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98",
  "packetDigest": "2fdec15e645760a6d80247283bf320e6fd46eb030abd1815eef07a986cff1c31",
  "brief": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\nRecover the release PR.",
  "packet": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\n## A\none\n## B\ntwo\n## C\nthree",
  "proposals": [
    {
      "label": "A",
      "lab": "claude",
      "model": "claude-fable-5-2",
      "effort": "high",
      "run": "proposal-run-1",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    },
    {
      "label": "B",
      "lab": "openai",
      "model": "gpt-6.3-astra",
      "effort": "high",
      "run": "proposal-run-2",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    },
    {
      "label": "C",
      "lab": "google",
      "model": "gemini-4-neon",
      "effort": "high",
      "run": "proposal-run-3",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    }
  ],
  "judges": [
    {
      "lab": "claude",
      "model": "claude-fable-5-2",
      "effort": "high",
      "run": "judge-run-4",
      "packetDigest": "2fdec15e645760a6d80247283bf320e6fd46eb030abd1815eef07a986cff1c31",
      "rank": [
        "B",
        "C",
        "A"
      ],
      "objections": [
        {
          "label": "A",
          "evidence": "The proposal omits a rollback check."
        }
      ],
      "strongestIdea": "Run the guide in CI."
    },
    {
      "lab": "openai",
      "model": "gpt-6.3-astra",
      "effort": "high",
      "run": "judge-run-5",
      "packetDigest": "2fdec15e645760a6d80247283bf320e6fd46eb030abd1815eef07a986cff1c31",
      "rank": [
        "A",
        "C",
        "B"
      ],
      "objections": [
        {
          "label": "B",
          "evidence": "The proposal skips the old release."
        }
      ],
      "strongestIdea": "Pin the rebase base."
    },
    {
      "lab": "google",
      "model": "gemini-4-neon",
      "effort": "high",
      "run": "judge-run-6",
      "packetDigest": "2fdec15e645760a6d80247283bf320e6fd46eb030abd1815eef07a986cff1c31",
      "rank": [
        "B",
        "A",
        "C"
      ],
      "objections": [
        {
          "label": "C",
          "evidence": "The proposal names a stopped path."
        }
      ],
      "strongestIdea": "Keep the release commit last."
    }
  ]
}
```

```sh exit=0
axstack dispatch --council --phase recovery --evidence council.json --json
```

## New subcommands

`axstack bind` and `axstack state` were unknown commands on 5.0.0. Their
arguments then went to the setup parser, which printed the general help for
install flags such as `--yes` together with `--help`. 6.0.0 routes each to
its own parser, which takes `--help` only on its own.

```sh exit=1 before=0 check=bind-help
axstack bind --yes --help
```

```text
Usage: axstack bind
```

`axstack bind` without a repository exited 1 as an unknown command. It now
holds with exit 2 before it reads GitHub, because it needs `--context` or
`--state`.

```sh exit=2 before=1 check=bind-bare
axstack bind
```

```text
hold: name --context or --state
```

`axstack fleet view --help` exited 1 on 5.0.0, because `fleet` knew only
`facts` and `brief`. It now prints the view's help.

```sh exit=0 before=1 check=fleet-view-help
axstack fleet view --help
```

```sh exit=1 before=0 check=state-help
axstack state --yes --help
```

```text
Usage: axstack state backup
```

`axstack state backup` exited 1 as an unknown command. It now previews the
host's state snapshot and holds with exit 2 until a state repository is
bound.

```sh exit=2 before=1 check=state-backup
axstack state backup
```

```text
State backup hold
```

`axstack state backup --help` now prints the backup help instead of failing.

```sh exit=0 before=1 check=state-backup-help
axstack state backup --help
```

```sh exit=0
axstack bind --help
axstack state --help
```

## Relaxed inputs

These inputs failed on 5.0.0 and pass on 6.0.0.

A Council packet may now credit something that is not a model, such as
"Generated by the build script". A model name more than three words after
"Generated by", or after a sentence or line break, no longer counts either.
A co-author line without a colon passes unless a model or lab name follows it
directly, so "co-authored-by a teammate" and "Co-Authored-By a Claude agent"
pass while "Co-Authored-By Claude" is still caught.

```json council-relaxed.json
{
  "format": "axstack-council-evidence/1",
  "phase": "recovery",
  "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98",
  "packetDigest": "8766d0aac2acd25e242fd0ad5740f3ee3c45ce7ffb2e2dc82fe16424257d1fd4",
  "brief": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\nRecover the release PR.",
  "packet": "Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.\n## A\none\nGenerated by the build script.\n## B\ntwo\nco-authored-by a teammate\n## C\nthree",
  "proposals": [
    {
      "label": "A",
      "lab": "claude",
      "model": "claude-fable-5-2",
      "effort": "high",
      "run": "proposal-run-1",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    },
    {
      "label": "B",
      "lab": "openai",
      "model": "gpt-6.3-astra",
      "effort": "high",
      "run": "proposal-run-2",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    },
    {
      "label": "C",
      "lab": "google",
      "model": "gemini-4-neon",
      "effort": "high",
      "run": "proposal-run-3",
      "briefDigest": "420a852a9d0316366acc63536d52b1749ce0a466c57f62139a50476478619b98"
    }
  ],
  "judges": [
    {
      "lab": "claude",
      "model": "claude-fable-5-2",
      "effort": "high",
      "run": "judge-run-7",
      "packetDigest": "8766d0aac2acd25e242fd0ad5740f3ee3c45ce7ffb2e2dc82fe16424257d1fd4",
      "rank": [
        "B",
        "C",
        "A"
      ],
      "objections": [
        {
          "label": "A",
          "evidence": "The proposal omits a rollback check."
        }
      ],
      "strongestIdea": "Run the guide in CI."
    },
    {
      "lab": "openai",
      "model": "gpt-6.3-astra",
      "effort": "high",
      "run": "judge-run-8",
      "packetDigest": "8766d0aac2acd25e242fd0ad5740f3ee3c45ce7ffb2e2dc82fe16424257d1fd4",
      "rank": [
        "A",
        "C",
        "B"
      ],
      "objections": [
        {
          "label": "B",
          "evidence": "The proposal skips the old release."
        }
      ],
      "strongestIdea": "Pin the rebase base."
    },
    {
      "lab": "google",
      "model": "gemini-4-neon",
      "effort": "high",
      "run": "judge-run-9",
      "packetDigest": "8766d0aac2acd25e242fd0ad5740f3ee3c45ce7ffb2e2dc82fe16424257d1fd4",
      "rank": [
        "B",
        "A",
        "C"
      ],
      "objections": [
        {
          "label": "C",
          "evidence": "The proposal names a stopped path."
        }
      ],
      "strongestIdea": "Keep the release commit last."
    }
  ]
}
```

```sh exit=0 before=2 check=council-relaxed
axstack dispatch --council --phase recovery --evidence council-relaxed.json --json
```

The legacy `pr-digest.js` mode now prints its help for `--help` instead of
rejecting the flag.

```sh exit=0 before=2 check=digest-help
bun skills/axstack/scripts/pr-digest.js --help
```
