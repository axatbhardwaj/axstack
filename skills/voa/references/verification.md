# Local verification and live boundary

Run checks from the Axstack checkout with an isolated fixture home and an owned
0700 `TMPDIR` outside `$HOME`, using disposable data only.

```bash
bun run test tests/workflows/voa-install.test.js \
  tests/workflows/voa-recovery.test.js tests/workflows/voa-cleanup.test.js \
  tests/workflows/voa-boundaries.test.js tests/workflows/voa-coverage.test.js \
  tests/workflows/voa-cli.test.js tests/workflows/voa-send.test.js
bun run test tests/installer/package.test.js tests/workflows/voa-wait-readback.test.js
bun pm pack --dry-run
```

Fixtures cover snooze, diagnosis, dependencies, dedupe, completion, holds,
Workers, bad/incomplete records, five-host budgets, owned cleanup/shared
services, status isolation, wake precedence, C4/C5 proof and `voa-send`
lint/install. CLI tests use synthetic JSON, no provider CLI on PATH and empty
fixture HOME; readback uses a fake runner; package tests byte-check through
uninstall. `quick_validate.py` checks authoring metadata only (not shipped).

Fixtures cannot prove native auth, pagination, cross-host links,
events/idempotency, Stop/restart/provider-failure queues, schedule binding,
SSH readback, deletion, live delivery or Teams browser delivery. Coordinator
owns any authorized canary after review (versions, host/thread, scope, budgets,
expiry, delivery IDs, cleanup readbacks). Install activates no recovery/timers.
