---
name: verify-axstack
description: Verify axstack's Bun CLI, packaged helper scripts and npm package contents when changing installation, workflow helpers or packaging in this repository.
---

# Verify axstack

Offline, non-browser verification recipe for this repository. Read the [feature map](features/README.md) and run every affected path. Never fix product code here. Hold acceptance if isolation or harness discovery is unavailable.

## Launch

From the candidate checkout, substitute a fresh scratch path and an existing private evidence directory outside scratch. Resolve the discovered skill path (`.agents/skills/verify-axstack` or its `.claude/skills` symlink). No daemon, port, or credential is needed.

```bash
REPO=$(git rev-parse --show-toplevel)
SKILL=$(realpath "$REPO/.agents/skills/verify-axstack")
BUN=$(realpath "$(command -v bun)")
NODE_DIR=$(dirname "$(command -v node)")
# Replace both literal paths for this run; never reuse another run's scratch.
TMPDIR=/tmp/axstack-verify-local
EVIDENCE=/absolute/private/evidence/verify-axstack
HOST_NET=$(readlink /proc/self/ns/net)
HOST_UID=$(id -u)
mkdir -m 700 /tmp/axstack-verify-local
test ! -L "$TMPDIR"
test "$(realpath "$TMPDIR")" = /tmp/axstack-verify-local
test "$(stat -c '%a:%u' "$TMPDIR")" = "700:$(id -u)"
mkdir -m 700 "$TMPDIR/home"
test -d "$EVIDENCE"
unshare --user --map-root-user --net -- env -i PATH="$(dirname "$BUN"):$NODE_DIR:/usr/sbin:/usr/bin:/bin" \
  HOME="$TMPDIR/home" TMPDIR="$TMPDIR" REPO="$REPO" SKILL="$SKILL" \
  EVIDENCE="$EVIDENCE" HOST_NET="$HOST_NET" HOST_UID="$HOST_UID" bash --noprofile --norc
```

Inside the offline shell, initialize handles. Failure of `unshare` holds driving. Record both host/inner UIDs and network namespace IDs (the full suite drops DAC capabilities inside the user namespace).

```bash
set -euo pipefail
ip link set lo up
cd "$REPO"
REV=$(git rev-parse HEAD)
SCRIPTS="$REPO/skills/axstack/scripts"
export REV SCRIPTS
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$TMPDIR/gitconfig"
: > "$GIT_CONFIG_GLOBAL"
chmod 600 "$GIT_CONFIG_GLOBAL"
printf '%s\n' "$REV" > "$EVIDENCE/revision.txt"
printf '%s\n' "shell PID=$$; no background services" > "$EVIDENCE/processes.txt"
printf '%s\n' "host uid=$HOST_UID; inner uid=$(id -u); host net=$HOST_NET; inner net=$(readlink /proc/self/ns/net)" > "$EVIDENCE/namespaces.log"
```

## Doctor

Define this read-only check in the offline shell and call it before **every** Drive path. Bun must meet `package.json.engines.bun`.

```bash
doctor() {
  test ! -L "$TMPDIR"
  test "$(stat -c '%a:%u' "$TMPDIR")" = "700:$(id -u)"
  test "$(realpath "$HOME")" = "$TMPDIR/home"
  test "$(readlink /proc/self/ns/net)" != "$HOST_NET"
  test "$(git -C "$REPO" rev-parse HEAD)" = "$REV"
  test "$(realpath "$SKILL/../../..")" = "$REPO"
  bun --version
  bun "$REPO/bin/axstack.js" --version
  git --version
}
doctor > "$EVIDENCE/doctor.log" 2>&1
```

### CI lint and typecheck

For maintainer verification, run `bun install --frozen-lockfile` in a temporary HOME (confirming `bun.lock` stays byte-identical) before Launch, then run both CI static gates:

```bash
doctor > "$EVIDENCE/ci-static-doctor.log" 2>&1
test -x "$REPO/node_modules/.bin/biome"
test -f "$REPO/node_modules/typescript/bin/tsc"
LINT_STATUS=0
TYPECHECK_STATUS=0
(cd "$REPO"; bun run lint) > "$EVIDENCE/ci-lint.log" 2>&1 || LINT_STATUS=$?
(cd "$REPO"; bun run typecheck) > "$EVIDENCE/ci-typecheck.log" 2>&1 || TYPECHECK_STATUS=$?
printf '%s\n' "$LINT_STATUS" > "$EVIDENCE/ci-lint-exit.txt"
printf '%s\n' "$TYPECHECK_STATUS" > "$EVIDENCE/ci-typecheck-exit.txt"
test "$LINT_STATUS" -eq 0
test "$TYPECHECK_STATUS" -eq 0
```

## Drive

Run every selected feature file and its assertions:

1. [Install, check, and multicall](features/install.md).
2. [Quota pacing and dispatch](features/dispatch.md).
3. [PR gates, shape, and retained receipts](features/reports.md).
4. [Package payload](features/package.md).
5. [Timers, native workflows, sandbox, and release](features/workflows.md).
6. [Fleet load telemetry](features/telemetry.md).
7. [Explain, Publish, and UI verification](features/ui.md).
8. [Anatomy source and theme](features/anatomy.md).

For the offline `publish-token.test.js` probe, copy an already cached **npm@12.0.2** package into this run's Bunx cache (never download or write to live HOME). Local runs skip with a stated reason if npm is not cached offline; CI fails on a missing cache.

```bash
NPM_SOURCE=/absolute/offline/npm-12.0.2
bun -e 'const p = await Bun.file(process.argv[1] + "/package.json").json(); if (p.name !== "npm" || p.version !== "12.0.2") throw Error("need cached npm@12.0.2");' "$NPM_SOURCE"
BUNX_CACHE="$TMPDIR/bunx-$(id -u)-npm@12.0.2"
mkdir -p "$BUNX_CACHE/node_modules/.bin"
cp -R "$NPM_SOURCE" "$BUNX_CACHE/node_modules/npm"
ln -s ../npm/bin/npm-cli.js "$BUNX_CACHE/node_modules/.bin/npm"
```

Run the full permission-aware test suite:

```bash
SUITE_STATUS=0
bun run test:all > "$EVIDENCE/full-suite.log" 2>&1 || SUITE_STATUS=$?
printf '%s\n' "$SUITE_STATUS" > "$EVIDENCE/full-suite-exit.txt"
test "$SUITE_STATUS" -eq 0
```

Use `bun run test` for targeted checks and `bun run test:all` for the full suite: the repository runner drops Linux root DAC capabilities via `setpriv` (bare `bun test` bypasses this guard). Keep `TMPDIR` outside `$HOME`.

## Evidence

- Store command logs, exit codes, JSON reports, and pack listings under `EVIDENCE`, bound to `revision.txt`.
- Check discovery in both harnesses: Codex lists `verify-axstack` from `.agents/skills`; Claude Code lists it via `.claude/skills`. Confirm `readlink .claude/skills/verify-axstack` equals `../../.agents/skills/verify-axstack`. Record unavailable harnesses as unverified.
- Never equate offline fixtures with live provider authentication, T3 MCP execution, or registry publication.

## Cleanup

Exit the offline shell, verify scratch identity from the outer shell, then delete it in one command:

```bash
test ! -L /tmp/axstack-verify-local
test "$(realpath /tmp/axstack-verify-local)" = /tmp/axstack-verify-local
test "$(stat -c '%a:%u' /tmp/axstack-verify-local)" = "700:$(id -u)"
rm -r /tmp/axstack-verify-local
```

Never delete `$HOME`, shared roots, globbed variables, or `EVIDENCE`. Confirm scratch is absent and `EVIDENCE` remains intact.

## Helpers

No custom helpers are needed. Recipes reuse `bin/axstack.js`, `bin/axstack-quota.js`, `tools/axnet-load/axnet-load.js`, `skills/axstack/scripts/`, and `tests/installer` / `tests/workflows`. Run repository-inspecting helpers from trusted cwd `/` with `bun --no-env-file` and explicit `--repo`. Never edit live home configuration.
