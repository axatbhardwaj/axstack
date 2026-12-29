# Read a skill from a private installation

This Linux x86_64 experiment installs one native program and four Markdown skills. The external launcher checks the installed program before running it. The installed program checks every file again and returns the requested skill. Editing Orient therefore blocks even an Observe read.

Use a disposable, offline workspace with procfs and a private copy of this directory, because the test creates temporary files and the launcher expects fixed mount points. Keep the existing installation separate. This experiment provides no release signing, harness registration or service migration.

## Build and test

Use Anomaly Blood 0.0.26 with its matching offline standard store, Clang and GNU ld. From a fresh copy of this directory with a private writable parent, run these commands.

```sh
umask 077
export BLOOD_CPU=generic BLOOD_JOBS=2
blood test --db ../db --offline --engine native
blood lint --db ../db
blood build --db ../db --offline --opt 0 -o ../axstack
```

Build twice from separately materialized trusted sources in clean roots with identical internal paths, because the installer needs an independent reference. Compare the programs byte for byte. Repeat for revision two with a different diagnostic build identifier in main.blood and a changed Observe example. Check that the program and Observe bytes differ between revisions.

## Prepare the private mount namespace

Use fresh, owned directories at mode 0700, because the installer refuses redirected or shared state. For each revision, copy one program as `axstack` at 0700 and the contents of `skills/` alongside it. Each phase directory contains only its `SKILL.md` at 0600. Keep a second such tree from the independent build as the reference.

- Mount the verified reference parent read-only as `/ref`, with children `one` and `two`. Validate these inputs independently before each trial, because the launcher trusts the mount provider.
- Mount an empty private directory at `/prefix` on a local filesystem. Keep this same directory across commands.
- Mount the matching input tree read-only at `/bundle` for install and update, including repeats. Omit it for verify, read and recover.
- Use a clean environment with umask 0077, procfs, the system ELF loader and libc. Run commands from a neutral directory. Keep untrusted writers out of the namespace, because the directory locks coordinate cooperating processes only.

## Exercise both revisions

```sh
# Mount the first input for this command.
/ref/one/axstack install
# Remove the bundle mount.
/ref/one/axstack verify
/ref/one/axstack skill read axstack-observe
# Mount the second input for this command.
/ref/one/axstack update
# Remove the bundle mount and check the changed example before recovery.
/ref/one/axstack skill read axstack-observe
/ref/one/axstack recover
/ref/one/axstack verify
```

Compare reads with each reference, including axstack-orient, axstack-decide and axstack-act. Change an installed skill in the selected slot and check that verify and read return 1 with empty stdout. Recover from the first reference and confirm the edit remains in its old slot. Always invoke the external launcher, because a substituted executable cannot verify itself.

A busy lock returns 75. After an uncertain final sync inspect the selection and verify again. A failed initial install, structural damage or exhausted slots can require a separate fresh prefix. Preserve the old directory for inspection, because the experiment never reclaims slots or partial attempts. Process interruption tests do not establish power-loss durability.
