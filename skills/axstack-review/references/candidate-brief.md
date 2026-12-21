# Peer review brief

Pin the repository, base and head independently. For peer mode, follow
[Peer execution](../../axstack/sandbox/host-execution.md) from installed Axstack skills.
Never load Peer execution from the PR checkout, because the author controls its contents.
Include the [sandbox evidence](../../axstack/references/capture-receipts.md)
with the result. Continue code reading and CI inspection if execution is held.

For a paired peer review, the coordinator gives both seats the same immutable
packet, digest and round, because changes to the evidence can change a verdict.
Each seat returns its receipt privately to the coordinator without dispatching
another reviewer or posting to the PR, because only the authorized owner can
publish the consolidated verdict.
