# Timers, native workflows, sandbox, and release

Prerequisites: Launch and Doctor from [SKILL.md](../SKILL.md). No live T3 server, hub credentials, Docker daemon, or npm registry access is required for the offline fixtures below.

## Saved New-chat defaults and single T3 server

Entry points: `skills/axstack/scripts/{sync-default,default-settings,hub-usage,hub-secret,single-server}.js` and `skills/axstack/systemd/*`.

```bash
doctor > "$EVIDENCE/timers-doctor.log" 2>&1
bun "$SCRIPTS/sync-default.js" --help > "$EVIDENCE/sync-default-help.txt"
bun "$SCRIPTS/single-server.js" --help > "$EVIDENCE/single-server-help.txt"
bun "$SCRIPTS/single-server.js" --dry-run > "$EVIDENCE/single-server-dry.json"
STATUS=0
bun run test \
  tests/workflows/default-cli.test.js \
  tests/workflows/default-settings.test.js \
  tests/workflows/default-live-input.test.js \
  tests/workflows/default-reset-timing.test.js \
  tests/workflows/hub-usage.test.js \
  tests/workflows/hub-secret.test.js \
  tests/workflows/hub-weekly-only.test.js \
  tests/workflows/single-server.test.js \
  tests/workflows/single-server-units.test.js \
  > "$EVIDENCE/timers-tests.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/timers-tests-exit.txt"
test "$STATUS" -eq 0
```

Proof: `sync-default --dry-run` mutates no settings and `--apply` updates only global `defaultModelSelection` while preserving project overrides; `single-server` keeps the unique `server-owner.sqlite` fd holder (or `server-runtime.json` fallback), respects the 120s grace window, and exits `0` in `--dry-run`. Installation never enables either timer.

## Peer sandbox isolation

Sandbox paths `skills/axstack/sandbox/**` and `tests/workflows/sandbox-*` carry no repository stop. Agents merge a PR editing them after an enhanced `--security` independent review.

```bash
doctor > "$EVIDENCE/sandbox-doctor.log" 2>&1
STATUS=0
bun run test tests/workflows/sandbox-*.test.js > "$EVIDENCE/sandbox-tests.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/sandbox-tests-exit.txt"
test "$STATUS" -eq 0
```

Proof: sandbox launcher contracts, `command-capture.js` integration, network/storage/namespace probes, reap locks, and peer-sandbox receipt verification pass offline fixtures without touching a live Docker daemon.

## Native T3 workflow packaging and health

Entry points: `src/workflow-*.js`, `skills/axstack/workflows/`. Keep `t3` on `PATH` if a disposable local binary is available; record any loader skip explicitly if absent.

```bash
doctor > "$EVIDENCE/native-workflows-doctor.log" 2>&1
STATUS=0
bun run test \
  tests/installer/workflow-opt-in.test.js \
  tests/installer/workflow-packed.test.js \
  tests/workflows/native-bundle.test.js \
  tests/workflows/workflow-health.test.js \
  tests/workflows/workflow-observe.test.js \
  tests/workflows/pr-triage-collect.test.js \
  tests/workflows/pr-triage-workflow.test.js \
  tests/workflows/fleet-cleanup-workflow.test.js \
  tests/workflows/fleet-cleanup-native.test.js \
  tests/workflows/release-reinstall-native.test.js \
  tests/workflows/release-reinstall-decision.test.js \
  tests/workflows/review-manager-replay.test.js \
  tests/workflows/review-manager-runtime.test.js \
  tests/workflows/review-manager-native.test.js \
  tests/workflows/watch-backstops-native.test.js \
  > "$EVIDENCE/native-workflows.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/native-workflows-exit.txt"
test "$STATUS" -eq 0
```

Repeat `tests/workflows/native-bundle.test.js` on the minimum supported Bun (`1.3.14`) when changing workflow bundles. Live host activation and fleet collection require approved private bindings per [workflow activation](../../../../docs/workflow-activation.md) and [workflow health](../../../../docs/workflow-health.md).

## Direct release publication and prose budget

Prose-budget changes use the usual merge checks, because CI reports both guidance byte targets and warns on overruns. The [PR gate recipe](reports.md#pr-gate-facts-and-pr-shape) checks that the prose-budget path passes and the policy file requires an opt-in from the trusted base.

```bash
doctor > "$EVIDENCE/release-doctor.log" 2>&1
STATUS=0
bun run test \
  tests/installer/publish-workflow.test.js \
  tests/installer/publish-credential.test.js \
  tests/installer/publish-token.test.js \
  tests/installer/publish-token-ci.test.js \
  tests/installer/registry-auth-workflow.test.js \
  tests/workflows/prose-size.test.js \
  > "$EVIDENCE/release-tests.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/release-tests-exit.txt"
test "$STATUS" -eq 0
```

Proof: `.github/workflows/publish.yml` enforces tag/manifest match, full suite, and cache-only `npm@12.0.2 publish . --access public`; `publish-token.test.js` proves synthetic Bearer transmission to a loopback Bun server when cached `npm@12.0.2` is prepared (or skips with an explicit local reason); `prose-size.test.js` reports the aggregate and always-loaded guidance byte totals and targets and warns on overruns. Live npm registry publication and 5-host reinstall remain separate driver-owned checks.

See [UI and Explain delivery](ui.md) and [Anatomy source and theme](anatomy.md) for visual checks.
