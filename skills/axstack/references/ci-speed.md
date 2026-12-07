# CI speed without lying

Use with [Performance loop](perf-loop.md) when the target is CI or PR feedback
time. Each change below is one measured loop attempt.

Target PR feedback under 1m at p50 and under 2m at p95.

## Inviolable rules

1. Run the full suite in a merge queue before anything reaches the default
   branch. Test selection only narrows PR feedback.
2. Never hide failures with retries, wider timeouts or skipped tests. A check
   that needs a retry has a bug: find and fix it.
3. Never check less. Lint rules and required checks only stay or grow.

## 1. Audit

Pull the last 150 CI runs and split every job into waiting, setup and running
time at p50 and p95. Fix the biggest bucket first.

## 2. Budgets

Fail any job that exceeds its budget.

- Waiting under 5s: use faster or warm runners, and cancel superseded runs on
  the same branch.
- Setup under 15s: use a baked runner image or persistent disk, caches seeded
  from the default branch with a hit rate above 95%, and a blobless clone.
- Slowest job under 35s: keep each required job independent so none waits on
  another.
- Lint under 1s, format under 1s and typecheck under 5s.
- Tests under 30s per shard: isolate modules, run in random order, balance
  shards by recorded per-file durations, and prove the shards together ran 100%
  of test files.
- Local hooks under 9s: enforce them with a git hook, not prose in AGENTS.md.

## 3. Tools and boundaries

- Before switching tools, run the old and new tools side by side and list
  everything the new tool misses.
- Pin stable tool versions.
- Never pin a canary or prerelease version unless the user asks.
- Never use personal or non-company infrastructure for company CI.

## 4. Delivery

- Ship one small PR per change with real before and after numbers.
- Bucket A: execute autonomous zero-spend wins first.
- Bucket B: present items that need an account, secret or extra spend as one
  list with expected monthly cost, and wait for approval.
- End with total CI time and cost, before and after.
