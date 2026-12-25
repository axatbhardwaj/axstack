# PR gates, shape, and receipts

Entry points: `skills/axstack/scripts/{pr-gate,t3-review,review-packet,pr-shape,pr-digest,schedule-drift,wait-record}.js`. Prerequisites: Launch's offline shell and temporary-home install; run repository-inspecting helpers from trusted cwd `/` with `bun --no-env-file`.

## PR gate facts and PR shape

```bash
doctor > "$EVIDENCE/pr-gate-doctor.log" 2>&1
mkdir "$TMPDIR/gate-repo"
git -C "$TMPDIR/gate-repo" init -q -b main
git -C "$TMPDIR/gate-repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit --allow-empty -qm 'chore: init'
gate_facts() {
  local base=$1
  shift
  (cd / && bun --no-env-file "$REPO/bin/axstack.js" pr facts --repo "$TMPDIR/gate-repo" --base "$base" --head HEAD "$@" --json)
}
BASE=$(git -C "$TMPDIR/gate-repo" rev-parse HEAD)
printf 'hello\n' > "$TMPDIR/gate-repo/README.md"
git -C "$TMPDIR/gate-repo" add README.md
git -C "$TMPDIR/gate-repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm 'docs: add fixture readme'
gate_facts "$BASE" > "$EVIDENCE/pr-gate-pass.json"
(cd /; bun --no-env-file "$REPO/skills/axstack/scripts/pr-shape.js" --repo "$TMPDIR/gate-repo" --base "$BASE" --head HEAD) > "$EVIDENCE/pr-shape-pass.json"
DOCS_BASE=$(git -C "$TMPDIR/gate-repo" rev-parse HEAD)
mkdir -p "$TMPDIR/gate-repo/docs"
printf 'fixture\n' > "$TMPDIR/gate-repo/docs/example.md"
git -C "$TMPDIR/gate-repo" add docs/example.md
git -C "$TMPDIR/gate-repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm 'docs: touch ordinary docs path'
gate_facts "$DOCS_BASE" --stops "$REPO/.axstack/stops.json" > "$EVIDENCE/pr-gate-prose.json"
PROSE_HEAD=$(git -C "$TMPDIR/gate-repo" rev-parse HEAD)
mkdir "$TMPDIR/gate-repo/.axstack"
cp "$REPO/.axstack/stops.json" "$TMPDIR/gate-repo/.axstack/stops.json"
git -C "$TMPDIR/gate-repo" add .axstack/stops.json
git -C "$TMPDIR/gate-repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm 'chore: opt in to policy merges'
STOP_STATUS=0
gate_facts "$PROSE_HEAD" > "$EVIDENCE/pr-gate-stop.json" || STOP_STATUS=$?
test "$STOP_STATUS" -eq 2
POLICY_BASE=$(git -C "$TMPDIR/gate-repo" rev-parse HEAD)
printf '{"stops":[],"allowPolicyMerge":false}\n' > "$TMPDIR/gate-repo/.axstack/stops.json"
git -C "$TMPDIR/gate-repo" add .axstack/stops.json
git -C "$TMPDIR/gate-repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm 'chore: edit policy'
gate_facts "$POLICY_BASE" > "$EVIDENCE/pr-gate-policy.json"
bun -e 'const e = process.env.EVIDENCE;
const ok = await Bun.file(e + "/pr-gate-pass.json").json();
const prose = await Bun.file(e + "/pr-gate-prose.json").json();
const st = await Bun.file(e + "/pr-gate-stop.json").json();
const policy = await Bun.file(e + "/pr-gate-policy.json").json();
const sh = await Bun.file(e + "/pr-shape-pass.json").json();
if (ok.terms["stop-paths"].status !== "pass" || ok.terms["commit-hygiene"].status !== "pass") throw Error("clean PR gate failed");
if (prose.terms["stop-paths"].status !== "pass") throw Error("ordinary docs path held");
const held = st.terms["stop-paths"].evidence.blockedPaths;
if (st.terms["stop-paths"].status !== "fail" || held.join() !== ".axstack/stops.json") throw Error("policy file hold missing");
const approved = policy.terms["stop-paths"];
if (approved.status !== "pass" || approved.evidence.matches[0]?.path !== ".axstack/stops.json") throw Error("policy opt-in or enhanced review signal missing");
if (st.terms["commit-hygiene"].status !== "pass") throw Error("stop fixture commits are not clean");
if (sh.totals.additions !== 1) throw Error("pr-shape mismatch");'
```

Run the PR-gate, shape, digest, drift, and wait-record tests:

```bash
doctor > "$EVIDENCE/reports-tests-doctor.log" 2>&1
STATUS=0
bun run test \
  tests/workflows/pr-gate.test.js \
  tests/workflows/t3-review.test.js \
  tests/workflows/review-packet.test.js \
  tests/workflows/pr-shape-helper.test.js \
  tests/workflows/pr-shape-proof.test.js \
  tests/workflows/pr-digest.test.js \
  tests/workflows/trusted-cwd.test.js \
  tests/workflows/schedule-drift.test.js \
  tests/workflows/quiet-facts.test.js \
  tests/workflows/wait-record.test.js \
  > "$EVIDENCE/reports-tests.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/reports-tests-exit.txt"
test "$STATUS" -eq 0
```

Proof: `axstack pr facts` passes clean single-file Conventional Commits and passes ordinary docs edits against the repository stops. It holds a policy edit (`exit 2`) until the trusted base opts in and reports the enhanced review match after opt-in. `pr-shape` measures additions. `schedule-drift` and `wait-record` pass offline fixtures.
