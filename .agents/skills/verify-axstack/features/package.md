# Inspect the package payload

Entry points: `package.json.files`, `bin/`, `src/`, `skills/`, `profiles/`, `tools/`, and `docs/*.md`. Checks: `tests/installer/package.test.js` and `tests/workflows/prose-size.test.js`. Prerequisites: Launch, Bun `>=1.3.14`, Linux with Bash and POSIX `grep`. The dry run needs no npm or network and writes no tarball.

For lockfile changes, verify `bun install --frozen-lockfile` leaves `bun.lock` byte-identical on both the minimum Bun in `package.json.engines` (`1.3.14`) and the authoring Bun.

```bash
doctor > "$EVIDENCE/package-doctor.log" 2>&1
find "$REPO" -maxdepth 1 -name '*.tgz' -printf '%f\n' | sort \
  > "$EVIDENCE/archives-before.txt"
(cd "$REPO"; bun pm pack --dry-run) > "$EVIDENCE/pack.log" 2>&1
find "$REPO" -maxdepth 1 -name '*.tgz' -printf '%f\n' | sort \
  > "$EVIDENCE/archives-after.txt"
cmp "$EVIDENCE/archives-before.txt" "$EVIDENCE/archives-after.txt"
declare -A PACKED=()
while read -r KIND SIZE FILE || [[ -n "$FILE" ]]; do
  if [[ "$KIND" == packed && -n "$FILE" ]]; then PACKED["$FILE"]=1; fi
done < "$EVIDENCE/pack.log"
for MEMBER in \
  bin/axstack.js \
  bin/axstack-quota.js \
  tools/axnet-load/axnet-load.js \
  tools/axnet-load/lib.js \
  profiles/presets/mixed.json \
  skills/axstack/references/t3-runtime.md \
  skills/axstack/scripts/quota.js \
  skills/axstack/scripts/quota-pace.js \
  skills/axstack/scripts/quota-pick.js \
  skills/axstack/scripts/quota-cache.js \
  skills/axstack/scripts/quota-rebalance.js \
  skills/axstack/scripts/quota-sources.js \
  skills/axstack/scripts/agy-usage.js \
  skills/axstack/scripts/hub-usage.js \
  skills/axstack/scripts/hub-secret.js \
  skills/axstack/scripts/default-settings.js \
  skills/axstack/scripts/sync-default.js \
  skills/axstack/scripts/dispatch.js \
  skills/axstack/scripts/model-binding.js \
  skills/axstack/scripts/pr-gate.js \
  skills/axstack/scripts/pr-shape.js \
  skills/axstack/scripts/pr-digest.js \
  skills/axstack/scripts/git-argv.js \
  skills/axstack/scripts/single-server.js \
  skills/axstack/scripts/wait-record.js \
  skills/axstack/scripts/fs-lock.js \
  skills/axstack/scripts/schedule-drift.js \
  skills/axstack/scripts/pr-triage-binding.js \
  skills/axstack/scripts/t3-workflow-read.js \
  skills/axstack/scripts/test-repository.js \
  skills/axstack/scripts/capture-identity.js \
  skills/axstack/scripts/command-capture.js \
  skills/axstack/scripts/evidence-inspector.js \
  skills/axstack/scripts/mermaid-check.js \
  skills/axstack/scripts/mermaid-export.js \
  skills/axstack/scripts/mermaid-figure.js \
  skills/axstack/scripts/image-evidence.js \
  skills/axstack/systemd/axstack-default-sync.service \
  skills/axstack/systemd/axstack-default-sync.timer \
  skills/axstack/systemd/axstack-single-server.service \
  skills/axstack/systemd/axstack-single-server.timer \
  skills/axstack/sandbox/Dockerfile \
  skills/axstack/sandbox/launcher-capture.js \
  skills/axstack/assets/mermaid-export.js \
  skills/axstack/vendor/mermaid/mermaid.min.js \
  skills/axstack/vendor/mermaid/LICENSE \
  skills/axstack/vendor/mermaid/ELK-LICENSE \
  skills/axstack/vendor/mermaid/THIRD-PARTY-NOTICES \
  skills/axstack/vendor/mermaid/PROVENANCE.md \
  skills/axstack/workflows/catalog.json \
  skills/axstack/workflows/bundle-digests.json \
  skills/axstack-implement/SKILL.md \
  skills/axstack-review/SKILL.md \
  skills/axstack-debug/SKILL.md \
  skills/axstack-perf/SKILL.md \
  skills/axstack-research/SKILL.md \
  skills/axstack-cleanup/SKILL.md \
  skills/axstack-explain/SKILL.md \
  skills/axstack-explain/assets/diagram-viewer.css \
  skills/axstack-explain/assets/diagram-viewer.js \
  skills/axstack-explain/references/design.md \
  skills/axstack-explain/references/neon.md \
  skills/axstack-explain/references/frontend-design/FRONTEND-DESIGN.md \
  skills/axstack-explain/references/frontend-design/LICENSE.txt \
  skills/axstack-explain/references/frontend-design/PROVENANCE.md \
  skills/axstack-publish/SKILL.md \
  skills/axstack-anatomy/SKILL.md \
  skills/axstack-teach/SKILL.md \
  skills/axstack-teach/SOCRATIC-TUTOR.md \
  skills/axstack-teach/LICENSE.md \
  skills/axstack-teach/PROVENANCE.md \
  skills/voa/SKILL.md; do
  [[ -n "${PACKED[$MEMBER]:-}" ]] || { echo "Missing package member: $MEMBER" >&2; exit 1; }
done
if grep -Eq '\.agents/|\.claude/|verify-axstack/|tests/workflows/fixtures/mermaid/' "$EVIDENCE/pack.log"; then
  echo 'repository verification files unexpectedly packaged' >&2
  exit 1
fi
```

*Parallel-branch note:* once `refactor/axstack-v2-lean-skills` merges, add `skills/axstack-plan/SKILL.md` and `skills/axstack-council/SKILL.md` to the `for MEMBER` list above. Once `feat/v2-quota-roles-installer-migration` merges, update `profiles/presets/mixed.json` if role data moves to `profiles/roles.json`.

Run the package and prose-budget suites:

```bash
doctor > "$EVIDENCE/package-tests-doctor.log" 2>&1
bun run test tests/installer/package.test.js tests/workflows/prose-size.test.js \
  > "$EVIDENCE/package-tests.log" 2>&1
```

Proof: exact-members index confirms all v2 CLIs, retained dependency scripts (`evidence-inspector.js`, `command-capture.js`, `fs-lock.js`), systemd units, sandbox assets, Mermaid vendor files, workflows, and kept skills are packed; repository verification assets and `docs/{specs,plans}/` are excluded; no `.tgz` archive is created.

## Optional npm comparison

Requires a caller-declared absolute `NPM_BIN` (prefer cached `npm@12.0.2`). Never install npm to satisfy this optional check.

```bash
doctor > "$EVIDENCE/npm-package-doctor.log" 2>&1
[[ "$NPM_BIN" = /* ]]
test -x "$NPM_BIN"
"$NPM_BIN" --version > "$EVIDENCE/npm-version.log"
NPM_STATUS=0
(cd "$REPO"; "$NPM_BIN" pack --dry-run --json) \
  > "$EVIDENCE/npm-pack.json" 2> "$EVIDENCE/npm-pack.stderr" || NPM_STATUS=$?
printf '%s\n' "$NPM_STATUS" > "$EVIDENCE/npm-pack-exit.txt"
test "$NPM_STATUS" -eq 0
bun -e 'const result = await Bun.file(process.env.EVIDENCE + "/npm-pack.json").json();
const packed = Array.isArray(result) ? result[0] : Object.values(result)[0];
const files = new Set(packed.files.map(({path}) => path));
const bun = await Bun.file(process.env.EVIDENCE + "/pack.log").text();
for (const [,path] of bun.matchAll(/^packed \S+ (.+)$/gm))
  if (!files.has(path)) throw Error("npm omitted " + path);'
```
