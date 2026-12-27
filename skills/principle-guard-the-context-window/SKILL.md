---
name: principle-guard-the-context-window
description: Apply when large logs, broad scans or raw tool dumps risk filling a thread.
user-invocable: false
---

# Guard the context window

Reserve thread history for active decisions, interfaces and verified results
rather than raw logs, because oversized transcripts push out constraints and
weaken reasoning. Apply within [contracts](../axstack/references/contracts.md).

- Filter logs, diffs and command output at the source using targeted queries or
  local scratch files, quoting only the deciding lines, so that noise stays out
  of the thread.
- Open only files and references whose trigger fits the task at hand, because
  speculative reading burns context without improving accuracy.
- Broad codebase scans, noisy test runs and multi-part exploration belong in
  scoped T3 child threads per [T3 runtime](../axstack/references/t3-runtime.md),
  leaving only a concise verified summary in the parent thread.
- Prefer exact links to commits, files, issues or scratch logs over large
  verbatim dumps, so that readers inspect raw detail only when needed.
