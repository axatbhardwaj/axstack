# Check the native pilot

From the repository root, `"$AXSTACK_CHECKER" index` checks exactly what Git
has staged under `native/`. Stage a type error and restore the working file.
The check still fails. For a build, append a fresh absolute output path under
a trusted directory outside the checkout, Git metadata and checker directory.
Existing files and links are refused.

## Prepare a trusted checker

Use a private Linux x86-64 runner with Git 2.56, Bash, GNU coreutils and find,
Clang and GNU ld in `/usr/bin`. Trials used Clang 23.1.5 and ld 2.47. Supply
Anomaly Blood 0.0.26 with its matching `std-store`. The bootstrap pins the
tested local compiler and store bytes. It neither downloads nor authenticates
a release.

Set `APPROVED` to an independent, reviewed export of `native/`, `TOOLS` to
the release directory and `PRIVATE` to an empty private directory outside the
checkout. Use absolute paths. Verify export hashes and modes against the
reviewed manifest before running anything, because the candidate cannot
establish its own trust. Use a clean environment and trusted Git configuration.
Run reviewed sources only or isolate the runner from credentials and network,
because native tests execute code. Give each run its own isolated `/tmp`,
because Blood can keep job coordination files there even with a private home.
The bootstrap and checker resolve dot components before creating compiler
homes. Use paths without control characters. Embedded spaces are supported.

```sh
umask 077
env -i PATH=/usr/bin:/bin "$APPROVED/dev/bootstrap" "$TOOLS" "$PRIVATE/gate"
export AXSTACK_CHECKER="$PRIVATE/gate/checker"
"$AXSTACK_CHECKER" index "$PRIVATE/axstack"
```

Bootstrap builds the checker separately. Discard a failed provisioning directory
and start with a fresh name. The checker reads raw Git objects, verifies the
layout, package, four skills and seven development files, then checks, lints,
runs native tests and builds in new private space. It checks all six required
test identities and their execution. Review test bodies separately, because
the same name can hide a weaker assertion. Changes to executable controls, layout
or package pins require separate review and reprovisioning. Edits to skill
text and documentation do not require a new checker. Diagnostics and the tree
ID go to stderr. A nonzero exit refuses the result. A killed process may leave
private scratch or an incomplete output.

## CI proposal and disposable tests

Provision the same trusted directory independently of the change. From the
checkout root pass the runner's full immutable commit ID, including the actual
merge result when applicable.

```sh
AXSTACK_CHECKER="$PRIVATE/gate/checker" "$PRIVATE/gate/dev/ci" "$COMMIT"
env -i PATH=/usr/bin:/bin "$APPROVED/dev/test" "$TOOLS" "$PRIVATE"
```

The test needs procfs, binutils, flock and jq. A disposable Orca fixture
exercises the receipt CLI with local and remote Dispatch records, missing
or conflicting runtime settings, prompt truncation and inconsistent mail.
Paired cases exercise approvals, explicit rejection, replay and duplicate seats.
The fixture runs without a paired account or network. It exercises private prefixes,
updates, rollback, tamper detection and a simulated interrupted first install.
It keeps disposable repositories and logs under the printed directory.
The proposed pre-commit hook runs the same index check in a mixed or shallow
repository. Only the current native files determine the verdict. The hook
accepts no arguments and requires the trusted external executable. The test
installs it only in disposable repositories. No active hook or hosted CI
configuration changes here.
