# Peer sandbox evidence

For peer reviews, supply inspector `review` even without limitations, because
the inspector verifies the sandbox receipt against the pinned repository and revisions.
Attach the host-written receipt as `review.sandboxReceipt`. Run the installed
`evidence-inspector.js --input <file>` from a trusted directory with
`bun --no-env-file`. Treat a missing or mismatched receipt as unverified.
