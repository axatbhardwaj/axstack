# Axstack VOA

VOA reads local work reports. Installing Axstack starts no collector,
changes no desktop settings and connects to no accounts. The public package
contains the reader, a standalone glass dashboard and a T3 Desktop switch.
Account bindings, workflows, team mappings and custom T3 builds stay private.

## Read a report

Point the CLI at a private directory populated by your own collector.
An absolute `--state-dir` overrides `AXSTACK_VOA_DIR`.

```sh
export AXSTACK_VOA_DIR="$HOME/.local/state/axstack-voa"
axstack voa status
axstack voa list
axstack voa week
(umask 077 && axstack voa dashboard > "$AXSTACK_VOA_DIR/report.html")
```

Open the HTML locally. It contains private work details and no scripts or
remote resources. Regenerate it for new data. Status shows feed counts,
list shows checkpoint progress and week shows objectives and blockers.
Add `--json` to any of those three commands for counts, raw slices or
the full weekly report respectively. Raw JSON may contain private links.

## Example inputs

`snapshot.json` supplies status, list and dashboard. Times are Unix milliseconds.

```json
{
  "at": 1796601600000,
  "feeds": {"Issues": [{"title": "Check release"}]},
  "gaps": [],
  "slices": [{
    "id": "delivery", "project": "Example", "title": "Release",
    "checkpoints": [
      {"id": "build", "title": "Build", "area": "Platform", "mine": true, "done": true, "children": []},
      {"id": "ship", "title": "Publish", "area": "Web", "done": false, "children": []}
    ]
  }]
}
```

Each checkpoint contributes an equal share among siblings. A parent's
progress is its children's average. Root `mine` and `area` fields select
overlapping views. End to end counts each root once.

`week.json` is optional for dashboard and required for week.

```json
{
  "at": 1796601600000, "plan": "Delivery", "week": 1, "cycle": "Sprint 4",
  "start": "2026-12-07", "end": "2026-12-13", "gaps": [],
  "goals": [{
    "owner": "Jo", "title": "Publish", "dependencies": [], "checked": false,
    "tickets": [{"id": "WEB-1", "title": "Ship", "owner": "Jo", "status": "Open", "done": false}]
  }],
  "blockers": [{
    "id": "WEB-1", "title": "Ship", "owner": "Jo", "since": 1796572800000,
    "by": ["Approval"], "affected": ["Release"]
  }]
}
```

The report shows blockers observed for at least eight hours as of collection.
Snapshot and week become stale after 30 and 135 minutes respectively.

## Axstack Now for T3 Desktop

The release includes the installer and pins the compatible T3 version,
frontend revision and SHA-256 digest. The desktop files travel separately
over the private fleet connection. Running `axstack install` alone leaves
T3 Desktop unchanged.

On a supported fleet desktop, close T3 and run `haoshoku --axstack`.
Haoshoku can reuse an exact local copy or fetch the pinned build. Open
**Axstack VOA → Arrange** to move sections or reset the order. Live agents
starts above Weekly progress. Each desktop remembers its own layout.

For an already downloaded build, check the desktop version against the
release and use absolute paths to the build and existing settings file.

```sh
axstack voa release --json
axstack voa verify --frontend /absolute/path/to/dist
axstack voa install --frontend /absolute/path/to/dist --settings /absolute/desktop-settings.json
```

Verification includes hidden files and rejects missing, extra or changed
files and symlinks. Install repeats that verification before changing the
desktop binding. An existing manual binding to another build is left alone.
An exact match with no receipt stays unmanaged. A matching VOA receipt
can enroll in upgrades and retains the original binding for rollback.
Keep the previous build until you have verified the new one.

Live agents uses T3 connections and permissions. Private reports and
fleet rankings still need their own data sources. Installation creates
no accounts, workflows or schedules.

## Manual T3 Desktop switch

Close T3 Desktop before switching. Supply an existing desktop settings JSON
object and a trusted, compatible T3 frontend build with an index.html.
The desktop runs that build with access to your workspace. The standalone
report above is a separate document and cannot replace the T3 application.

```sh
axstack voa enable --settings /absolute/desktop-settings.json --frontend /absolute/trusted/dist
axstack voa disable --settings /absolute/desktop-settings.json
```

Reopen T3 after either command. Enable stores the previous customFrontend
binding in a private .voa.json receipt beside the settings file. Disable
restores it, preserving other settings, and removes the receipt. If you
changed the binding manually, the switch refuses to overwrite it. Disable
before uninstalling Axstack or switching manually to a different build.
