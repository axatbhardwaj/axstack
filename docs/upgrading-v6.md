# Upgrading to Axstack 6.0.0

Axstack 6.0.0 is a major release because four checks are stricter. Inputs
that passed on 5.0.0 can now fail. No command or flag was removed, and the
[v5 upgrade guide](upgrading-v5.md) still applies. Every other change since
5.0.0 adds a command, flag, mode or output field.

| Check | 5.0.0 input on 6.0.0 | Fix |
|---|---|---|
| `axstack dispatch --capabilities` | exit 1 | Give every provider both booleans and a `models` array |
| `axstack dispatch --now` | exit 1 | Use RFC 3339 with `Z`, `+HH:MM` or `+HHMM` |
| `axstack fleet facts` with `hosts` | exit 1 | Drop `hosts`, or give each host a `card` object |
| `mermaid-check.js --overview` in LR | exit 1 | Draw the overview TB in labeled tiers |
| Council packet with a model credit | exit 2 | Remove the credit line from the packet |

One output also changed. When a Council's first capabilities read lacks a
seat, `axstack dispatch --council` still exits 2 but prints
`action: "reread"` instead of `action: "held"`. Treat both as a hold, or
rerun with `--capabilities-reread FILE` at least 30 seconds later.

Each section shows a 5.0.0 input, what 6.0.0 reports, and the fix.
`tests/workflows/upgrading-v6.test.js` writes every file on this page and runs
every command against the real helpers.

## Dispatch inputs

`settings.json` and `usage.json` keep dispatch offline. The capabilities file
lists a provider that T3 reported without its child-task booleans or models.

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

```sh exit=1 before=0
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities-before.json --now 2026-12-12T12:00:00Z --json
```

```text
--capabilities provider opencode needs a canRunChildTask boolean
```

6.0.0 checks every provider entry, not only the one it picks, and exits 1
before any hold or probe. Each provider needs a unique `providerInstanceId`,
`canRunChildTask` and `canRunCrossProviderChildTask` booleans, and a `models`
array, which may be empty. Model ids and option ids must be unique, and
option values must be strings or booleans.

```json capabilities.json
{"providers": [
  {"providerInstanceId": "codex", "driverKind": "codex", "canRunChildTask": true, "canRunCrossProviderChildTask": true,
   "models": [{"id": "gpt-6.3-astra", "options": [{"id": "reasoningEffort", "values": ["high"]}]}]},
  {"providerInstanceId": "opencode", "driverKind": "opencode", "canRunChildTask": false, "canRunCrossProviderChildTask": false,
   "models": []}
]}
```

`--now` now takes only RFC 3339 times with a zone. A date alone, or a time
without a zone, exits 1.

```sh exit=1 before=0
axstack dispatch --role axstack-reviewer --author-lab claude --settings settings.json --usage-file usage.json --capabilities capabilities.json --now 2026-12-12 --json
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

```sh exit=1 before=0
axstack fleet facts --snapshot fleet-before.json --now 2026-12-12T12:00:00Z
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

## Dense overviews in LR

An overview may run LR only when it has more than 25 edges. 5.0.0 counted
invisible `~~~` links toward that limit; 6.0.0 counts only drawn edges. This
overview has 12 drawn edges and 14 invisible links.

````markdown overview-before.md
# Release path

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
````

```sh exit=1 before=0
bun skills/axstack/scripts/mermaid-check.js --overview overview-before.md
```

```text
overview block 1 must be a flowchart TB unless a dense overview uses LR
```

Draw the overview TB with labeled tiers of about five nodes each, and drop
the invisible links that only spaced the LR layout.

````markdown overview.md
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
  subgraph Build
    s0["Intake"]
    s1["Plan"]
    s2["Draft"]
    s3["Review"]
    s4["Repair"]
  end
  subgraph Ship
    s5["Recheck"]
    s6["Merge"]
    s7["Tag"]
    s8["Publish"]
  end
  subgraph Land
    s9["Install"]
    s10["Verify"]
    s11["Report"]
    s12["Close"]
  end
  s0 --> s1
  s1 --> s2
  s2 --> s3
  s3 --> s4
  s4 --> s5
  s5 --> s6
  s6 --> s7
  s7 --> s8
  s8 --> s9
  s9 --> s10
  s10 --> s11
  s11 --> s12
```
````

```sh exit=0
bun skills/axstack/scripts/mermaid-check.js --overview overview.md
```

## Council packet credits

The anonymous judging packet must not credit a model. 5.0.0 caught "Generated
by" and "Generated with" followed by a single space, but missed "Generated
using" and wider spacing. 6.0.0 catches a credit to a model or lab name in
any of these forms. It also stops flagging credits that name no model, such
as "Generated by the build script".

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

```sh exit=2 before=0
axstack dispatch --council --phase recovery --evidence council-before.json --json
```

```text
attribution leak in the anonymous packet
```

Remove the credit from the packet, then record `packetDigest` again from the
new packet text.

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
      "run": "judge-run-1",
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
      "run": "judge-run-2",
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
      "run": "judge-run-3",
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
