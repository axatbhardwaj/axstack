# Axstack Now for T3 Desktop

**Retired and unsupported.** Axstack neither installs nor packages this
archive. The [offline report](../docs/voa.md) remains available.

[frontend.patch](frontend.patch) contains the web changes from private
revision `8b1a6d597f0d5672faa614149f13d587ba643a49` against
[T3 Code v0.1.16](https://github.com/pingdotgg/t3code/tree/v0.1.16),
commit `64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff`. See the upstream
[MIT license](LICENSE). Sanitization replaced identities, locations,
services, model names and example data. The patch differs from the private
revision. Its SHA-256 is
`61bc4e284b33b18ca062cfbc6b227df5da74483c6538cb734bc4d01affdd7a3b`.

## Read the source

The patch applies to a clean checkout of that commit. Applying and staging
it reproduced the sanitized source tree. Build and runtime compatibility
are unverified. From this archive directory, use a fresh destination.

```sh
patch_file="$PWD/frontend.patch"
sha256sum "$patch_file"
git clone --depth 1 --branch v0.1.16 https://github.com/pingdotgg/t3code.git t3-reference
cd t3-reference
test "$(git rev-parse HEAD)" = 64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff &&
  git apply --check "$patch_file" &&
  git apply "$patch_file"
```

Paths below start in `apps/web/src`. Dashboard file names without a
directory are in `components/now`.

## Screens and file map

`components/sidebar/SidebarChrome.tsx` and `components/CommandPalette.tsx`
opened the home route. `routes/_chat.index.tsx` kept the hosted and
no-project empty states. `NowDashboard.tsx` composed seven sections on
one page, in the default order from `voaLayout.ts`.

| Section | What it showed | Start here |
| --- | --- | --- |
| Needs attention | The leading thread request and a priority list with source filters, the next meeting and coverage gaps | `NowDashboard.tsx`, `VoaBrief.tsx`, `voaSignals.ts` |
| Live agents | Open or completed work grouped by task or machine. Expand a row for recent activity, context and estimated main-agent cost | `nowModel.ts`, `NowFleet.tsx`, `AgentDetails.tsx`, `agentMetrics.ts` |
| Fleet | Connection state, CPU, RAM, worker rank and the suggested model | `FleetOverview.tsx` |
| Quota & costs | Pooled limits, resets and seven days of reported and estimated model costs | `AgentUsage.tsx`, `agentUsageQuota.tsx`, `agentUsageModel.ts` |
| Weekly progress | Objectives by owner, unique linked tickets, team blockers, assessments and reconciliation gaps | `VoaWeek.tsx`, `weekModel.ts` |
| Checkpoints | Nested work, scope changes and progress by contributor, area or whole project. Siblings had equal weight at each depth | `VoaSlices.tsx`, `voaProgress.ts` |
| Agent insights | Daily tokens, sessions, cached input and current failures on live machines | `agentUsageHistory.tsx`, `agentUsageModel.ts` |

The expanded page used responsive columns in `VoaWeek.tsx` and
`agentUsageQuota.tsx`. In `nowLabels.ts`, thread markers used the theme's
info color for requests, success for running, warning for waiting,
destructive for stopped and muted for completed.

**Arrange** supported dragging, step buttons and reset.
`VoaLayoutEditor.tsx` saved order under `t3code:voa-layout:v1` in local
storage and warned on write failure. Reset removed the key.
`voaLayout.ts` dropped unknown and duplicate entries, appended missing
sections and preserved the slot of hidden checkpoints.

**Elsewhere** appeared above an idle composer in eligible chats.
`components/ChatView.tsx` and `components/chat/ChatComposer.tsx` guarded
visibility. `elsewhere.ts` excluded the current task, snoozed work and
stopped or completed rows. `ElsewhereTab.tsx` linked to up to five other
tasks and listed machines without live data.

## Architecture

T3 supplied connections, thread state, file reads and commands. The web
client derived a shared view for the dashboard and chat. The file readers
depended on an external report producer.

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 50
    rankSpacing: 70
---
flowchart TB
  accTitle: Dashboard architecture
  accDescr: T3 supplied live state and report files to the web client. Chat shared the task view. Layout stayed local.
  t3["T3 environments"] --> shells["Thread shells and connections"]
  t3 --> metrics["Resources and usage"]
  files["External reports"] --> reads["T3 project file reads"]
  shells --> model["Shared task view"]
  model --> chat["Elsewhere in chat"]
  model --> home["Dashboard"]
  metrics --> home
  reads --> home
  storage["Local section order"] --> home
```

`useNowView.ts` distinguished connected machines still syncing from those
with live shells. `nowModel.ts` keyed threads by environment and thread ID,
followed delegation across machines and kept independent forks separate.
Offline machines stayed visible without contributing cached work.

`AgentControls.tsx` and `agentControls.logic.ts` linked to chat, workflows
and handoff. Stopping a run or retrying failed workspace preparation
required confirmation and a fresh check of the live host, permission and
run ID. Those actions could change live work.

## Data flow and failure behavior

`useVoaSnapshot.ts` read both reports through T3 on a designated live host.
Errors, truncation or failed parsing made that report unavailable.
The fleet panel and automatic drafts read a separate ranking independently.

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 50
    rankSpacing: 70
---
flowchart TB
  accTitle: Report data flow
  accDescr: Snapshot feeds joined live pull requests. Weekly data supplied goals.
  snapshot["snapshot.json"] --> brief["Priority and source lists"]
  live["Live thread pull requests"] --> brief
  snapshot --> points["Checkpoints and thread progress"]
  week["week.json"] --> goals["Owner totals and team blockers"]
```

- **Snapshot** refreshed at a 60-second interval. `voaSignals.ts` checked
  version 1, slices, notes and gaps. It skipped malformed feed rows and
  recorded gaps. `VoaBrief.tsx` replaced the forge feed with linked pull
  requests from live threads. After 30 minutes, priority showed only
  eligible forge items and the next meeting disappeared. Source tabs
  could still show stale data. Missing snapshots hid checkpoints.
- **Week** refreshed at a 120-second interval. `weekModel.ts` required
  assessments and marked reports stale after 135 minutes. Owner filters
  applied to objectives. Team blockers needed eight hours of observation
  at collection time, even when the report aged.
- **Usage** covered connected machines. `AgentUsage.tsx` distinguished
  failed scans, partial totals and empty windows. `agentUsageQuota.tsx`
  warned about checks older than ten minutes.
- **Fleet** refreshed ranking every 30 seconds while visible with a live
  report host. `FleetOverview.tsx` distinguished missing fresh data from
  an empty ranking. `hooks/fleetRanking.ts` accepted version 1, unique
  UUIDs, up to 16 KiB, at most 90 seconds old and at most five seconds
  ahead of the clock.

## Automatic drafts

The ranking narrowed the set of workers. T3 still checked resources
before the composer applied a route.

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 50
    rankSpacing: 70
---
flowchart TB
  accTitle: Automatic draft routing
  accDescr: Fresh rankings constrained the worker list. Otherwise T3 used native scoring. Both paths checked worker eligibility.
  rank["ranking.json"] --> valid{"Fresh and valid?"}
  valid -->|Yes| ranked["Ranked workers only"]
  valid -->|No| native["Native fallback pool"]
  ranked --> check["Check eligibility and load"]
  native --> check
  check --> draft["Recheck draft before sending"]
```

1. `components/chat/useDraftEnvironmentRouting.ts` filtered connected
   project machines by weight and referenced threads. It excluded the
   steering host. `hooks/useLoadBalancedEnvironment.ts` refreshed ranking
   and resources before sending, with 1.5-second and five-second timeouts.
2. `hooks/fleetRanking.ts` treated a valid ranking as exhaustive. An empty
   or disjoint list gave no automatic choice. Missing, invalid or expired
   data fell back to T3 scoring among eligible workers.
3. A recommended model needed an available project provider, quota and a
   supported high effort option. Explicit picks, multiple selections and
   applicable project defaults protected the existing choice.
   `components/chat/useComposerSelection.ts` recorded explicit choices.
4. `components/chat/useComposerSend.ts` checked the draft, project and
   recommended selection again. A mismatch could stop the send and ask
   the user to review the draft.

## Limits of this archive

Only the web diff is here. It includes adjacent tests and eleven
`i18n/translations/*.json` files. Some strings remain English. Translation
keys were retained, so changed copy may need fresh extraction. The patch
also touches `components/ui/select.tsx` and `themeBackground.test.ts`.

There are no collectors, ranking producer, live reports, configured T3
connections or desktop build. The host IDs, paths, workspace links and
model examples in the readers and routing code are placeholders. A web
app would need its own authenticated data and command interfaces, including
the permission checks behind the desktop actions.
