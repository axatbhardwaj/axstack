# PR gates, shape, and retained receipts

Entry points: `skills/axstack/scripts/{pr-gate,pr-shape,pr-digest,schedule-drift,wait-record,evidence-inspector,command-capture,capture-identity}.js`. Prerequisites: Launch's offline shell and temporary-home install; run repository-inspecting helpers from trusted cwd `/` with `bun --no-env-file`.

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
SANDBOX_BASE=$(git -C "$TMPDIR/gate-repo" rev-parse HEAD)
mkdir -p "$TMPDIR/gate-repo/skills/axstack/sandbox"
printf 'fixture\n' > "$TMPDIR/gate-repo/skills/axstack/sandbox/check.js"
git -C "$TMPDIR/gate-repo" add skills/axstack/sandbox/check.js
git -C "$TMPDIR/gate-repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm 'chore: touch sandbox path'
mkdir -p "$TMPDIR/gate-repo/tests/workflows"
printf '{}\n' > "$TMPDIR/gate-repo/tests/workflows/prose-budget.json"
git -C "$TMPDIR/gate-repo" add tests/workflows/prose-budget.json
git -C "$TMPDIR/gate-repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm 'chore: touch prose budget path'
gate_facts "$SANDBOX_BASE" --stops "$REPO/.axstack/stops.json" > "$EVIDENCE/pr-gate-prose.json"
(cd /; bun --no-env-file "$REPO/skills/axstack/scripts/pr-shape.js" --repo "$TMPDIR/gate-repo" --base "$SANDBOX_BASE" --head HEAD) > "$EVIDENCE/pr-shape-sandbox.json"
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
const sb = await Bun.file(e + "/pr-shape-sandbox.json").json();
if (ok.terms["stop-paths"].status !== "pass" || ok.terms["commit-hygiene"].status !== "pass") throw Error("clean PR gate failed");
if (prose.terms["stop-paths"].status !== "pass") throw Error("prose budget path held");
const held = st.terms["stop-paths"].evidence.blockedPaths;
if (st.terms["stop-paths"].status !== "fail" || held.join() !== ".axstack/stops.json") throw Error("policy file hold missing");
const approved = policy.terms["stop-paths"];
if (approved.status !== "pass" || approved.evidence.matches[0]?.path !== ".axstack/stops.json") throw Error("policy opt-in or enhanced review signal missing");
if (st.terms["commit-hygiene"].status !== "pass") throw Error("stop fixture commits are not clean");
if (sh.totals.additions !== 1 || sh["sandbox-path"].status !== "pass") throw Error("pr-shape mismatch");
if (sb["sandbox-path"].status !== "fail") throw Error("pr-shape sandbox hold missing");'
```

## Retained dependency helpers (`evidence-inspector`, `command-capture`)

Retained where active workflows require them: `evidence-inspector.js` for peer-sandbox receipt verification, `command-capture.js` for `sandbox/launcher-capture.js` and `mermaid-export.js`.

```bash
doctor > "$EVIDENCE/inspector-doctor.log" 2>&1
bun "$SCRIPTS/evidence-inspector.js" --help > "$EVIDENCE/inspector-help.txt"
bun -e 'const head = "a".repeat(40), base = "b".repeat(40);
const item = { id: "rate-limit", head, base, boundary: "HTTP 403/429",
  acceptedProofKinds: ["runtime"], sourceScope: "external",
  changedAt: "2026-01-01T00:00:00Z", raisedAt: "2026-01-02T00:00:00Z" };
await Bun.write(process.env.EVIDENCE + "/inspector-input.json", JSON.stringify({
  schemaVersion: 1, repository: "https://github.com/example/project.git", head, base,
  items: [item], dispositions: [{ id: item.id, head, base, boundary: item.boundary, status: "open" }] }));'
cp "$EVIDENCE/inspector-input.json" "$TMPDIR/inspector-before.json"
bun "$SCRIPTS/evidence-inspector.js" --input "$EVIDENCE/inspector-input.json" > "$EVIDENCE/inspector-run.json"
cmp "$TMPDIR/inspector-before.json" "$EVIDENCE/inspector-input.json"
bun -e 'const r = await Bun.file(process.env.EVIDENCE + "/inspector-run.json").json();
if (r.terms.length !== 1 || r.terms[0].status !== "fail" || r.terms[0].reasonCode !== "limitation-open") throw Error("inspector mismatch");'
```

Run the PR-gate, shape, digest, drift, wait-record, capture, and inspector tests:

```bash
doctor > "$EVIDENCE/reports-tests-doctor.log" 2>&1
STATUS=0
bun run test \
  tests/workflows/pr-gate.test.js \
  tests/workflows/pr-shape-helper.test.js \
  tests/workflows/pr-shape-proof.test.js \
  tests/workflows/pr-digest.test.js \
  tests/workflows/watch-sandbox-path.test.js \
  tests/workflows/schedule-drift.test.js \
  tests/workflows/wait-record.test.js \
  tests/workflows/capture.test.js \
  tests/workflows/evidence-inspector.test.js \
  tests/workflows/evidence-inspector-cli.test.js \
  > "$EVIDENCE/reports-tests.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/reports-tests-exit.txt"
test "$STATUS" -eq 0
```

Proof: `axstack pr facts` passes clean single-file Conventional Commits and passes prose-budget edits against the repository stops. It holds a policy edit (`exit 2`) until the trusted base opts in and reports the enhanced review match after opt-in. `pr-shape` measures additions and `sandbox-path`. `evidence-inspector` reports open limitations read-only. `wait-record` and `capture` (`command-capture`) pass offline fixtures.
