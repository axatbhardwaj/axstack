# Inspect the package payload

Entry points: `package.json.files`, `bin/axstack.js`, packaged `skills/` and
`profiles/`, including candidate-publication and watch repair-publication;
checks: `tests/installer/package.test.js`, `tests/workflows/prose-size.test.js`
and `tests/workflows/publication-repair.test.js`. Prerequisites: Launch, Bun >=1.3.14,
Linux with Bash and POSIX grep.
The dry run needs no npm or network and performs no install, publish, registry
request, or archive write.

For dependency-lock changes, verify frozen install and this dry run on both the
minimum Bun in `package.json.engines` and the authoring Bun. Confirm frozen
install leaves the lock byte-unchanged; `tests/installer/tooling.test.js` guards
the minimum runtime's supported lockfile format.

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
for MEMBER in skills/axstack-align/SKILL.md \
  skills/axstack-audit/SKILL.md \
  skills/axstack-audit/references/record.md \
  skills/axstack-improve/SKILL.md \
  skills/axstack/references/contracts.md \
  skills/axstack/references/parallel-first.md \
  skills/axstack/references/lifecycle.md \
  skills/axstack/references/role-roster.md \
  skills/axstack/references/t3-runtime.md \
  skills/axstack/references/ui-verification.md \
  skills/axstack-brainstorm/SKILL.md \
  skills/axstack-brainstorm/references/arena.md bin/axstack.js skills/axstack/scripts/dispatch-plan.js \
  skills/axstack/scripts/dispatch.js \
  skills/axstack/scripts/hooks-check.js \
  skills/axstack/scripts/design-matrix.js skills/axstack/references/axiomatic-design.md \
  skills/axstack-spec/SKILL.md skills/axstack-tickets/SKILL.md skills/axstack-implement/SKILL.md \
  skills/axstack/scripts/mermaid-check.js skills/axstack/scripts/mermaid-export.js \
  skills/axstack/scripts/mermaid-figure.js skills/axstack-explain/assets/diagram-viewer.css \
  skills/axstack-explain/assets/diagram-viewer.js \
  skills/axstack/assets/mermaid-export.js skills/axstack/vendor/mermaid/mermaid.min.js \
  skills/axstack/vendor/mermaid/LICENSE skills/axstack/vendor/mermaid/ELK-LICENSE \
  skills/axstack/vendor/mermaid/THIRD-PARTY-NOTICES skills/axstack/vendor/mermaid/PROVENANCE.md \
  skills/axstack/scripts/fleet-route.js skills/axstack/scripts/fleet-config.js \
  skills/axstack/scripts/fleet-facts.js skills/axstack/scripts/fleet-scope.js \
  skills/axstack/references/local-artifacts.md skills/axstack/references/fleet-route-schema.md \
  skills/axstack/scripts/fleet-route-cli.js skills/axstack/scripts/fleet-dispatch.js \
  skills/axstack/scripts/fleet-sample.js skills/axstack/scripts/fleet-proc.js \
  skills/axstack/scripts/fleet-sample-cli.js skills/axstack/scripts/fleet-sample-manifest.js \
  skills/axstack/scripts/fleet-sample-io.js \
  skills/axstack/scripts/fleet-inventory.js skills/axstack/scripts/fleet-destination.js \
  skills/axstack/scripts/fleet-receipt.js skills/axstack/references/fleet-dispatch.md \
  skills/axstack/references/fleet-verification.md \
  profiles/presets/mixed.json skills/axstack/references/candidate-publication.md \
  skills/axstack-spec/references/format.md \
  skills/axstack/references/preview.md skills/axstack/references/pr-chain.md \
  skills/axstack/scripts/single-server.js \
  skills/axstack/systemd/axstack-single-server.service \
  skills/axstack/systemd/axstack-single-server.timer \
  skills/axstack/scripts/sync-default.js \
  skills/axstack/scripts/hub-usage.js \
  skills/axstack/scripts/quota.js skills/axstack/scripts/quota-pace.js \
  skills/axstack/scripts/quota-pick.js skills/axstack/scripts/quota-cache.js \
  skills/axstack/scripts/agy-usage.js skills/axstack/scripts/quota-rebalance.js \
  skills/axstack/scripts/quota-sources.js bin/axstack-quota.js \
  skills/axstack/scripts/default-settings.js \
  skills/axstack/scripts/hub-secret.js \
  skills/axstack/references/thread-title-instructions.txt \
  skills/axstack/systemd/axstack-default-sync.service \
  skills/axstack/systemd/axstack-default-sync.timer \
  skills/axstack-publish/SKILL.md skills/axstack-publish/references/review-briefs.md \
  skills/axstack/scripts/ledger-reconcile.js \
  skills/axstack/scripts/wait-record.js \
  skills/axstack-explain/references/design.md \
  skills/axstack-explain/references/neon.md \
  skills/axstack-explain/references/frontend-design/FRONTEND-DESIGN.md \
  skills/axstack-explain/references/frontend-design/LICENSE.txt \
  skills/axstack-explain/references/frontend-design/PROVENANCE.md \
  skills/axstack-teach/SKILL.md \
  skills/axstack-teach/SOCRATIC-TUTOR.md \
  skills/axstack-teach/LICENSE.md \
  skills/axstack-teach/PROVENANCE.md \
  skills/axstack-watch/references/repair-publication.md; do
  [[ -n "${PACKED[$MEMBER]:-}" ]] || { echo "Missing package member: $MEMBER" >&2; exit 1; }
done
if grep -Eq '\.agents/|\.claude/|verify-axstack/|tests/workflows/fixtures/mermaid/' "$EVIDENCE/pack.log"; then
  echo 'repository verification files unexpectedly packaged' >&2
  exit 1
fi
```

Proof: complete pack listing independently contains CLI, helpers, presets and
both current publication references (`candidate-publication.md`, `preview.md`), excludes the
repository verification skill and Claude symlink, and creates no new tarball.
Review the full inventory for accidental data before any publication.
Prose-size scans only `skills/`, excluding the upstream paths in the shared
vendored-path constant; owned guidance still counts. Preserve its measured
ceiling and all history comments.
For publication instruction changes, check semantic removal/inversion and
equivalent rewording, retained checkout guards and the current prose budget:

```bash
doctor > "$EVIDENCE/publication-doctor.log" 2>&1
bun run test tests/workflows/publication-repair.test.js \
  tests/workflows/publication-integrity.test.js tests/workflows/review-checkout.test.js \
  tests/workflows/prose-size.test.js tests/workflows/frontend-design-source.test.js > "$EVIDENCE/publication-suite.log" 2>&1
```

These checks prove packaged instruction contracts, not live publication.
`package.test.js` also proves Publish's packed bytes, owned installation,
repeat install and uninstall under all three presets.
Gotcha: `--dry-run` proves a file selection, not a successful registry publish.

## Axiomatic design package acceptance

After the dry run, run the [axiomatic handoff check](workflows.md#axiomatic-design-handoff)
at the same integrated revision. That check builds a separate archive in
owned scratch, installs its assets into fixture skills, and invokes the
installed checker on the report design. Keep the dry-run inventory and
archive comparison alongside the test log. The package inventory covers
member selection. The fixture exercises the helper and active phase
instructions from the installed bytes. Record the installed helper on each
host during ordinary release verification.

## Parallel-first package acceptance

The member loop above requires the shared `parallel-first.md` contract in the
actual dry-run listing. Verify relative links/anchors from packaged entrypoints
against Ready work, Ownership, Dependencies and repairs, Evidence and Authority.
Run the combined installer/discovery acceptance after all package tips are
integrated, plus the full suite at that exact head. A missing shared reference
at a package-only tip is pending integration, never a package PASS or waiver.

Retain `pack.log`, before/after archive lists, candidate head/base, consumed
package tips and loaded instruction hashes. Run
`tests/installer/package.test.js` and `tests/workflows/public-docs.test.js` after
recipe edits; preserve scoped red/green and mutation/rewording evidence.
Use [workflow acceptance](workflows.md#parallel-first-acceptance-outcomes-16)
for native Outcomes 3–5; packing, fixture MATCH and instruction tests alone
cannot clear their merge/release gate. Keep installed-version preflight separate
from candidate overrides and never edit live home instructions during development.


## Optional npm comparison

This comparison additionally requires npm; Bun alone cannot execute it.
Use a declared absolute npm executable (prefer the cached npm@12.0.2 used by
release publishing), a private HOME/cache, and the offline Launch shell. Never install npm
to make this optional check pass. Retain its complete JSON and actual exit.

```bash
doctor > "$EVIDENCE/npm-package-doctor.log" 2>&1
[[ "$NPM_BIN" = /* ]] # caller-declared absolute npm executable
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

This verifies selected package files, never registry publication. The npm JSON
shape differs by npm version; capture the version with the comparison.
