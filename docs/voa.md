# Axstack VOA

VOA reads local work reports. Installing Axstack starts no collector,
changes no desktop settings and connects to no accounts. The public package
contains the reader, a standalone dashboard and a desktop rollback command.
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

## Restore your earlier T3 Desktop setting

Axstack Now for T3 Desktop is retired. The [source archive](https://github.com/axatbhardwaj/axstack/tree/main/voa-now)
is available for reference. The offline dashboard still works.

Close T3 Desktop and run the following command with the absolute path to
your desktop settings file. Reopen T3 Desktop after a successful rollback.

```sh
axstack voa disable --settings /absolute/path/to/desktop-settings.json
```

- If `customFrontend` contains only the directory recorded in the adjacent
  `.voa.json` receipt, the command restores the earlier value (absent,
  null or custom), keeps other preferences and removes the receipt.
- If both the current and saved values are absent or null, the command
  removes only the receipt. The settings file stays byte-for-byte intact.
- Otherwise the command leaves both files alone. This includes a missing
  or damaged receipt, extra frontend options and a saved custom frontend
  when the current value is absent or null. Check the files against a
  trusted backup before restoring manually.
