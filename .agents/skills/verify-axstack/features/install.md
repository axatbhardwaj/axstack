# Install, check, and multicall

Entry points: `bin/axstack.js`, `src/installer.js`, `src/capabilities.js`, `src/path-shim.js`, `src/multicall.js`. Prerequisites: Launch's offline shell and private temporary `HOME`. No network or live `HOME` write is allowed.

```bash
doctor > "$EVIDENCE/install-doctor.log" 2>&1
export PRESET=mixed # Recommended v2 policy; current CLI also accepts codex-only|claude-only.
bun "$REPO/bin/axstack.js" --version > "$EVIDENCE/version.log"
bun -e 'const p = await Bun.file("package.json").json(); const v = await Bun.file(process.env.EVIDENCE + "/version.log").text(); if (v.trim() !== "axstack " + p.version) throw Error(v);'
bun "$REPO/bin/axstack.js" install --preset "$PRESET" --bundle "$REPO" \
  --skills-dir "$HOME/.agents/skills" \
  --instructions "$HOME/AGENTS.md" --no-claude-settings --yes \
  > "$EVIDENCE/install.log" 2>&1
bun "$REPO/bin/axstack.js" install --preset "$PRESET" --bundle "$REPO" \
  --skills-dir "$HOME/.agents/skills" \
  --instructions "$HOME/AGENTS.md" --no-claude-settings --yes \
  > "$EVIDENCE/install-repeat.log" 2>&1
grep -Fq 'no changes (idempotent' "$EVIDENCE/install-repeat.log"
bun "$REPO/bin/axstack.js" check --bundle "$REPO" \
  --skills-dir "$HOME/.agents/skills" --instructions "$HOME/AGENTS.md" \
  > "$EVIDENCE/check.log" 2>&1 || CHECK_STATUS=$?
printf '%s\n' "${CHECK_STATUS:-0}" > "$EVIDENCE/check-exit.txt"
grep -Eq 'bundle ok:|instruction owned:' "$EVIDENCE/check.log"
test -f "$HOME/.agents/skills/.axstack-manifest.json"
test -f "$HOME/.agents/skills/axstack/roles.json"
test -f "$HOME/.agents/skills/axstack-anatomy/SKILL.md"
cmp "$REPO/skills/axstack-publish/SKILL.md" "$HOME/.agents/skills/axstack-publish/SKILL.md"
cp "$HOME/.agents/skills/.axstack-manifest.json" "$EVIDENCE/install-manifest.json"
cp "$HOME/.agents/skills/axstack/roles.json" "$EVIDENCE/installed-roles.json"
cp "$HOME/AGENTS.md" "$EVIDENCE/installed-instructions.md"
for SUB in quota dispatch pr load workflow; do
  bun "$REPO/bin/axstack.js" "$SUB" --help > "$EVIDENCE/help-$SUB.txt"
done
```

Run the installer, capability, PATH-shim, multicall, and legacy-retirement suites:

```bash
doctor > "$EVIDENCE/install-suite-doctor.log" 2>&1
STATUS=0
bun run test \
  tests/installer/install.test.js \
  tests/installer/capabilities.test.js \
  tests/installer/path-shim.test.js \
  tests/installer/multicall.test.js \
  tests/installer/instructions.test.js \
  tests/installer/codex-canonical-root.test.js \
  tests/installer/claude-settings.test.js \
  tests/installer/stale-cleanup.test.js \
  tests/installer/archify-retirement.test.js \
  tests/installer/legacy-archify.test.js \
  > "$EVIDENCE/install-suite.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/install-suite-exit.txt"
test "$STATUS" -eq 0
```

Proof: version matches `package.json`; install writes owned skills, `roles.json`, and the `<!-- axstack:begin v1 -->` routing block; repeat install is idempotent; `check` validates bundle, instructions, capabilities, and `axstack-path` shim drift; all five multicall subcommands respond to `--help`. Offline missing `git`/`gh`/`t3` rows are explicit environment gaps, not a host check pass. Installation alone never proves live harness reload or provider auth.
