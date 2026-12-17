# Quota pacing and dispatch

Entry points: `bin/axstack-quota.js`, `skills/axstack/scripts/{quota,quota-pace,quota-pick,quota-cache,quota-rebalance,quota-sources,agy-usage,dispatch,council-evidence,model-binding}.js`. Prerequisites: Launch's offline shell and sanitized fixtures only; no live hub, `agy` probe, or T3 dispatch.

```bash
doctor > "$EVIDENCE/dispatch-doctor.log" 2>&1
bun -e 'import { NOW, agy, catalogs, hub, liveIo, settings } from "./tests/workflows/quota-fixtures.js";
const e = process.env.EVIDENCE;
await Bun.write(e + "/quota-usage.json", JSON.stringify([hub(liveIo()), agy({ neonWeekly: 0.72 })], null, 2));
await Bun.write(e + "/quota-settings.json", JSON.stringify(settings(), null, 2));
const catDir = e + "/quota-catalogs";
await Bun.write(catDir + "/.keep", "");
for (const c of catalogs()) await Bun.write(`${catDir}/${c.instanceId}.json`, JSON.stringify(c, null, 2));
await Bun.write(e + "/quota-now.txt", new Date(NOW).toISOString());'
NOW_ISO=$(cat "$EVIDENCE/quota-now.txt")
bun "$REPO/bin/axstack.js" quota status \
  --settings "$EVIDENCE/quota-settings.json" \
  --usage-file "$EVIDENCE/quota-usage.json" \
  --now "$NOW_ISO" --json > "$EVIDENCE/quota-status.json"
bun "$REPO/bin/axstack.js" dispatch --role axstack-author \
  --settings "$EVIDENCE/quota-settings.json" \
  --usage-file "$EVIDENCE/quota-usage.json" \
  --catalog-dir "$EVIDENCE/quota-catalogs" \
  --now "$NOW_ISO" --json > "$EVIDENCE/dispatch-author.json"
bun "$REPO/bin/axstack.js" dispatch --role axstack-reviewer --author-lab openai --round 1 \
  --settings "$EVIDENCE/quota-settings.json" \
  --usage-file "$EVIDENCE/quota-usage.json" \
  --catalog-dir "$EVIDENCE/quota-catalogs" \
  --now "$NOW_ISO" --json > "$EVIDENCE/dispatch-reviewer.json"
bun "$REPO/bin/axstack.js" dispatch --council --phase recovery \
  --settings "$EVIDENCE/quota-settings.json" \
  --usage-file "$EVIDENCE/quota-usage.json" \
  --catalog-dir "$EVIDENCE/quota-catalogs" \
  --now "$NOW_ISO" --json > "$EVIDENCE/dispatch-council.json"
ROUND_HOLD=0
bun "$REPO/bin/axstack.js" dispatch --role axstack-reviewer --author-lab openai --round 3 \
  --settings "$EVIDENCE/quota-settings.json" \
  --usage-file "$EVIDENCE/quota-usage.json" \
  --catalog-dir "$EVIDENCE/quota-catalogs" \
  --now "$NOW_ISO" --json > "$EVIDENCE/dispatch-round-hold.json" 2>&1 || ROUND_HOLD=$?
test "$ROUND_HOLD" -eq 2
bun -e 'const e = process.env.EVIDENCE;
const st = await Bun.file(e + "/quota-status.json").json();
const au = await Bun.file(e + "/dispatch-author.json").json();
const rv = await Bun.file(e + "/dispatch-reviewer.json").json();
const co = await Bun.file(e + "/dispatch-council.json").json();
if (!st.pools?.claude || !st.pools?.openai || !st.pools?.google) throw Error("missing pool status");
if (au.isolation !== "worktree" || !au.target?.model) throw Error("author must force worktree");
if (rv.lab === "openai" || !rv.target?.model) throw Error("reviewer shared author lab");
if (co.mode !== "judged" || co.requiredCalls !== 6 || co.proposals?.length !== 3 || co.judges?.length !== 3) throw Error("council panel mismatch");
if (new Set(co.proposals.map((s) => s.lab)).size !== 3 || co.judges.some((s) => s.delegateArgs?.role !== "review")) throw Error("council labs or judges mismatch");'
```

Run the quota and dispatch unit suites:

```bash
doctor > "$EVIDENCE/dispatch-tests-doctor.log" 2>&1
STATUS=0
bun run test \
  tests/workflows/quota-pace.test.js \
  tests/workflows/quota-pick.test.js \
  tests/workflows/quota-cache.test.js \
  tests/workflows/quota-cli.test.js \
  tests/workflows/quota-rebalance.test.js \
  tests/workflows/agy-usage.test.js \
  tests/workflows/dispatch.test.js \
  tests/workflows/council-panel.test.js \
  tests/workflows/council-evidence.test.js \
  > "$EVIDENCE/dispatch-tests.log" 2>&1 || STATUS=$?
printf '%s\n' "$STATUS" > "$EVIDENCE/dispatch-tests-exit.txt"
test "$STATUS" -eq 0
```

Proof: all three labs pace from sanitized hub + `agy` fixtures (ignoring `3p-*` buckets); `axstack dispatch` forces `isolation:"worktree"` on writers, excludes every author lab from `axstack-reviewer`, enforces the 2-round review cap (`exit 2` on round 3 without `--security`), plans always-judged Council phases with three proposals and three blind `high` judges, validates completed Council evidence statelessly, bans `low`/`xhigh`/`max`/`Ultrafast` targets and scopes Sol, Sonnet, Haiku, Luna, Terra and Hydrogen to their designated seats. Offline fixtures prove CLI logic only, not live provider auth or T3 execution.
