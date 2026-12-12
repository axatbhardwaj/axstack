---
name: axstack-cleanup
description: Use to reconcile finished T3 work and safely retire owned threads, scratch, worktrees, watches and merged branches.
---

# Cleanup

Follow [contracts](../axstack/references/contracts.md). Work from a named
scope and fresh T3, Git and forge evidence. A routine sweep covers only
settled resources with proven ownership. Treat every candidate separately.

1. List projects, tasks, thread identities and descendants, worktrees,
   branches, upstream tips, PRs and active watches. Read completed results
   first. Keep user chats, the current driver, active or taken-over sessions,
   pending tasks, shared resources and anything with ambiguous ownership.
   Age or a quiet terminal alone proves no settlement.
2. Verify terminal status, accepted output and no pending descendants. Stop
   only identified owned watches or temporary services whose job has ended.
   Check unresolved holds and consumers before settling. Never cancel live
   work as part of a stale-resource sweep.
3. Preserve commits, useful patches, reports and redacted evidence outside
   disposable storage. Read back the saved bytes and hashes. Verify the
   restore path before removing originals. A backup does not authorize
   deleting unmerged work.
4. Reconcile `git worktree list --porcelain`, current HEAD, staged changes,
   untracked and ignored files, upstream divergence and actual publication.
   Check for local commits, unpublished child dependencies and open PR bases.
   Retain unmerged, foreign or shared work pending explicit permission.
5. Use `t3_thread_organize` only for eligible owned descendants. Verify
   settlement or archival independently of worktree removal. Let T3 finish
   native cleanup before acting on leftovers, because both can affect paths.

## Safe deletion

Immediately before each removal recheck identity, liveness and inventory.
Use a literal owned path, never a glob or repository root. Reject symlinks,
special files, unexpected hard links, unknown contents or changed ownership.
For generated untracked scratch inside a checkout, compare
`git clean -nd -- <exact-prefix>` to the inspected inventory before using
`git clean -fd -- <exact-prefix>`. Never expand scope or remove ignored
files with a broad clean. Keep other dirt for its owner.

For a remaining clean, settled checkout use `git worktree remove <path>`
without force. Verify absence. Retire a local branch with `git branch -d`
only after confirming the exact tip is preserved, merged and unused. Check
all direct children and consumers before a separately authorized remote
deletion. Never delete at enqueue. Verify branch absence and retained refs.

Report removed, retained and blocked items with reasons and recovery paths.
On retry read back state and apply only pending eligible operations.
